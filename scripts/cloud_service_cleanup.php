<?php
declare(strict_types=1);

/**
 * Repeatable service cleanup, timer sync, image cleanup, and install-service link script.
 *
 * Safe to run multiple times on both local and cloud deployments (idempotent).
 *
 * CLI usage:
 *   php scripts/cloud_service_cleanup.php --allow-main-db
 */

if (!function_exists('runCloudServiceCleanup')) {
    /**
     * Collect normalized basenames of image files referenced by rows in a table.
     *
     * @return array<string, true>
     */
    function cloudCleanupCollectReferencedBasenames(PDO $pdo, string $table): array {
        $refs = [];
        try {
            $rows = $pdo->query("SELECT image_path, thumb_path FROM {$table}")->fetchAll(PDO::FETCH_ASSOC);
            foreach ($rows as $row) {
                foreach (['image_path', 'thumb_path'] as $col) {
                    $val = trim((string)($row[$col] ?? ''));
                    if ($val !== '') {
                        $refs[basename(str_replace('\\', '/', $val))] = true;
                    }
                }
            }
        } catch (Throwable $e) {
            // Table or columns unavailable in partial test schemas
        }
        return $refs;
    }

    /**
     * Check whether a category row is still referenced anywhere before deleting it.
     */
    function cloudCleanupCategoryIsReferenced(PDO $pdo, int $catId, string $catCode, string $catType = 'service'): bool {
        if ($catType === 'service') {
            $svcStmt = $pdo->prepare("SELECT COUNT(*) FROM services WHERE category_id = ? OR (category_id IS NULL AND LOWER(category) = ?)");
            $svcStmt->execute([$catId, strtolower($catCode)]);
            if ((int)$svcStmt->fetchColumn() > 0) {
                return true;
            }
        }

        try {
            $prodSql = $catType === 'product'
                ? "SELECT COUNT(*) FROM products WHERE category_id = ? OR LOWER(category) = ?"
                : "SELECT COUNT(*) FROM products WHERE category_id = ?";
            $prodStmt = $pdo->prepare($prodSql);
            $prodStmt->execute($catType === 'product' ? [$catId, strtolower($catCode)] : [$catId]);
            if ((int)$prodStmt->fetchColumn() > 0) {
                return true;
            }
        } catch (Throwable $e) {
            // Ignore if category_id is absent on products
        }

        try {
            $expStmt = $pdo->prepare("SELECT COUNT(*) FROM expenses WHERE category_id = ?");
            $expStmt->execute([$catId]);
            if ((int)$expStmt->fetchColumn() > 0) {
                return true;
            }
        } catch (Throwable $e) {
            // expenses table may not have category_id
        }

        return false;
    }

    /**
     * Execute the service cleanup workflow:
     *  1. Delete unused 'Hell' and 'Oils & Parts' service categories.
     *  2. Sync services.base_duration_minutes to each service's small_car per-vehicle time.
     *  3. Assign Engine Bay Wash and Brake Pad Replacement photos, set all other services to icon (NULL),
     *     and move unreferenced image files from public/uploads/services/ to a backup directory.
     *  4. Link Engine Oils and Oil Filters product categories to the active Oil Change service.
     */
    function runCloudServiceCleanup(PDO $pdo, array $options = []): array {
        $rootDir = dirname(__DIR__);
        require_once $rootDir . '/core/InstallServiceManager.php';
        $servicesDir = rtrim((string)($options['services_upload_dir'] ?? ($rootDir . DIRECTORY_SEPARATOR . 'public' . DIRECTORY_SEPARATOR . 'uploads' . DIRECTORY_SEPARATOR . 'services')), "\\/");
        $backupDir = rtrim((string)($options['image_backup_dir'] ?? ($rootDir . DIRECTORY_SEPARATOR . 'storage' . DIRECTORY_SEPARATOR . 'backups' . DIRECTORY_SEPARATOR . 'unused_service_images')), "\\/");

        $deletedCategories = [];
        $skippedCategories = [];
        $syncedBaseDurations = 0;
        $updatedImages = [];
        $clearedImagesCount = 0;
        $movedFiles = [];
        $linkedProductCategories = 0;
        $fixedProductCategories = 0;
        $linkedSparePartProducts = 0;
        $deletedTestProducts = [];
        $updatedKhmerNames = 0;
        $oilChangeServiceId = 0;

        $startedTx = !$pdo->inTransaction();
        if ($startedTx) {
            $pdo->beginTransaction();
        }

        try {
            // 1. Delete unused test/misplaced categories ('Hell', 'Oils & Parts', product 'Test')
            $catCandidates = $pdo->query("
                SELECT id, type, code, name_en
                FROM categories
                WHERE (type = 'service' AND (LOWER(code) IN ('hell', 'parts') OR LOWER(name_en) IN ('hell', 'oils & parts')))
                   OR (type = 'product' AND (LOWER(code) = 'test' OR LOWER(name_en) = 'test'))
            ")->fetchAll(PDO::FETCH_ASSOC);

            $delCatStmt = $pdo->prepare("DELETE FROM categories WHERE id = ?");
            foreach ($catCandidates as $cat) {
                $catId = (int)$cat['id'];
                $catCode = (string)($cat['code'] ?? '');
                $catType = (string)($cat['type'] ?? 'service');
                if (cloudCleanupCategoryIsReferenced($pdo, $catId, $catCode, $catType)) {
                    $skippedCategories[] = $cat['name_en'] . " (#{$catId})";
                    continue;
                }
                $delCatStmt->execute([$catId]);
                if ($delCatStmt->rowCount() > 0) {
                    $deletedCategories[] = $cat['name_en'] . " (#{$catId})";
                }
            }

            // 1b. Delete unreferenced leftover test product ('gh')
            $testProds = $pdo->query("SELECT id, name_en FROM products WHERE LOWER(TRIM(name_en)) = 'gh'")->fetchAll(PDO::FETCH_ASSOC);
            foreach ($testProds as $tp) {
                $tpId = (int)$tp['id'];
                $referenced = false;
                foreach ([
                    "SELECT COUNT(*) FROM order_items WHERE product_id = ?",
                    "SELECT COUNT(*) FROM parts_requests WHERE product_id = ?",
                    "SELECT COUNT(*) FROM stock_movements WHERE product_id = ?",
                    "SELECT COUNT(*) FROM service_part_requirements WHERE product_id = ?",
                ] as $refSql) {
                    try {
                        $rStmt = $pdo->prepare($refSql);
                        $rStmt->execute([$tpId]);
                        if ((int)$rStmt->fetchColumn() > 0) {
                            $referenced = true;
                            break;
                        }
                    } catch (Throwable $e) {
                        // Optional table in partial schemas
                    }
                }
                if (!$referenced) {
                    $pdo->prepare("DELETE FROM products WHERE id = ?")->execute([$tpId]);
                    $deletedTestProducts[] = $tp['name_en'] . " (#{$tpId})";
                }
            }

            // 2. Sync base_duration_minutes to match Small Car estimated_minutes
            $smallCarRows = $pdo->query("
                SELECT sp.service_id, sp.estimated_minutes, s.base_duration_minutes
                FROM service_prices sp
                JOIN services s ON s.id = sp.service_id
                WHERE sp.vehicle_type = 'small_car' AND sp.estimated_minutes > 0
            ")->fetchAll(PDO::FETCH_ASSOC);

            $updBaseStmt = $pdo->prepare("UPDATE services SET base_duration_minutes = ? WHERE id = ?");
            foreach ($smallCarRows as $row) {
                $targetMins = (int)$row['estimated_minutes'];
                if ((int)$row['base_duration_minutes'] !== $targetMins) {
                    $updBaseStmt->execute([$targetMins, (int)$row['service_id']]);
                    $syncedBaseDurations++;
                }
            }

            // 3. Assign verified photos to Engine Bay Wash & Brake Pad Replacement; clear all others to NULL (icon)
            $engineImg600 = 'svc_eb85fc94f4c2_1794816076_600.webp';
            $engineImg200 = 'svc_eb85fc94f4c2_1794816076_200.webp';
            $brakeImg600 = 'svc_8531fd86101b_1794848203_600.webp';
            $brakeImg200 = 'svc_8531fd86101b_1794848203_200.webp';

            $engineBayServiceId = (int)$pdo->query("
                SELECT id FROM services
                WHERE LOWER(name_en) LIKE '%engine bay%'
                ORDER BY is_active DESC, id ASC
                LIMIT 1
            ")->fetchColumn();

            $brakePadServiceId = (int)$pdo->query("
                SELECT id FROM services
                WHERE LOWER(name_en) LIKE '%brake pad%'
                ORDER BY is_active DESC, id ASC
                LIMIT 1
            ")->fetchColumn();

            $keepIds = [];
            $updImgStmt = $pdo->prepare("UPDATE services SET image_path = ?, thumb_path = ? WHERE id = ?");

            if ($engineBayServiceId > 0 && is_file($servicesDir . DIRECTORY_SEPARATOR . $engineImg600)) {
                $thumb = is_file($servicesDir . DIRECTORY_SEPARATOR . $engineImg200)
                    ? 'public/uploads/services/' . $engineImg200
                    : 'public/uploads/services/' . $engineImg600;
                $updImgStmt->execute(['public/uploads/services/' . $engineImg600, $thumb, $engineBayServiceId]);
                $keepIds[] = $engineBayServiceId;
                $updatedImages['engine_bay_wash'] = $engineBayServiceId;
            }

            if ($brakePadServiceId > 0 && is_file($servicesDir . DIRECTORY_SEPARATOR . $brakeImg600)) {
                $thumb = is_file($servicesDir . DIRECTORY_SEPARATOR . $brakeImg200)
                    ? 'public/uploads/services/' . $brakeImg200
                    : 'public/uploads/services/' . $brakeImg600;
                $updImgStmt->execute(['public/uploads/services/' . $brakeImg600, $thumb, $brakePadServiceId]);
                $keepIds[] = $brakePadServiceId;
                $updatedImages['brake_pad_replacement'] = $brakePadServiceId;
            }

            if (!empty($keepIds)) {
                $placeholders = implode(',', array_fill(0, count($keepIds), '?'));
                $clrStmt = $pdo->prepare("
                    UPDATE services
                    SET image_path = NULL, thumb_path = NULL
                    WHERE id NOT IN ({$placeholders})
                      AND (image_path IS NOT NULL OR thumb_path IS NOT NULL)
                ");
                $clrStmt->execute($keepIds);
                $clearedImagesCount = $clrStmt->rowCount();
            } else {
                $clearedImagesCount = (int)$pdo->exec("
                    UPDATE services
                    SET image_path = NULL, thumb_path = NULL
                    WHERE image_path IS NOT NULL OR thumb_path IS NOT NULL
                ");
            }

            // 4. Link Engine Oils and Oil Filters product categories to the active Oil Change service
            $oilChangeServiceId = (int)$pdo->query("
                SELECT id FROM services
                WHERE LOWER(name_en) LIKE '%oil%change%' AND is_active = 1
                ORDER BY id ASC
                LIMIT 1
            ")->fetchColumn();

            if ($oilChangeServiceId > 0) {
                $linkStmt = $pdo->prepare("
                    UPDATE categories
                    SET install_service_id = ?
                    WHERE type = 'product'
                      AND LOWER(code) IN ('engine_oil', 'oil_filter')
                      AND COALESCE(install_service_id, 0) != ?
                ");
                $linkStmt->execute([$oilChangeServiceId, $oilChangeServiceId]);
                $linkedProductCategories = $linkStmt->rowCount();
            }

            // 4b. Fix products whose category_id points to the wrong category (e.g., service category #2 instead of product category)
            $prodCatRows = $pdo->query("SELECT id, code FROM categories WHERE type = 'product'")->fetchAll(PDO::FETCH_ASSOC);
            $prodCatByCode = [];
            foreach ($prodCatRows as $pcr) {
                $prodCatByCode[strtolower(trim((string)$pcr['code']))] = (int)$pcr['id'];
            }
            $allProducts = $pdo->query("SELECT id, category, category_id FROM products")->fetchAll(PDO::FETCH_ASSOC);
            $fixProdCatStmt = $pdo->prepare("UPDATE products SET category_id = ? WHERE id = ?");
            foreach ($allProducts as $pr) {
                $pCode = strtolower(trim((string)($pr['category'] ?? '')));
                if ($pCode !== '' && isset($prodCatByCode[$pCode])) {
                    $expectedCatId = $prodCatByCode[$pCode];
                    if ((int)($pr['category_id'] ?? 0) !== $expectedCatId) {
                        $fixProdCatStmt->execute([$expectedCatId, (int)$pr['id']]);
                        $fixedProductCategories++;
                    }
                }
            }

            // 4c. Link unlinked spare-part products individually to their matching active technician service
            $techServices = InstallServiceManager::getActiveTechnicianServices($pdo);
            if (!empty($techServices)) {
                $spareProducts = $pdo->query("
                    SELECT id, name_en, category, install_service_id
                    FROM products
                    WHERE LOWER(category) = 'spare_part'
                ")->fetchAll(PDO::FETCH_ASSOC);
                $linkProdStmt = $pdo->prepare("UPDATE products SET install_service_id = ? WHERE id = ? AND COALESCE(install_service_id, 0) = 0");
                foreach ($spareProducts as $sp) {
                    if ((int)($sp['install_service_id'] ?? 0) > 0) {
                        continue;
                    }
                    $suggestedSvcId = InstallServiceManager::suggestInstallServiceIdForProduct($sp, $techServices);
                    if ($suggestedSvcId !== null && $suggestedSvcId > 0) {
                        $linkProdStmt->execute([$suggestedSvcId, (int)$sp['id']]);
                        if ($linkProdStmt->rowCount() > 0) {
                            $linkedSparePartProducts++;
                        }
                    }
                }
            }

            // 4d. Fill missing Khmer names for core service category & Oil Change service
            $kmCatStmt = $pdo->prepare("
                UPDATE categories
                SET name_km = ?
                WHERE type = 'service'
                  AND LOWER(code) = 'wash'
                  AND (name_km IS NULL OR TRIM(name_km) = '' OR LOWER(TRIM(name_km)) = LOWER(TRIM(name_en)))
            ");
            $kmCatStmt->execute(['សេវាលាងរថយន្ត']);
            $updatedKhmerNames += $kmCatStmt->rowCount();

            $kmSvcStmt = $pdo->prepare("
                UPDATE services
                SET name_km = ?
                WHERE LOWER(name_en) LIKE '%oil%change%'
                  AND (name_km IS NULL OR TRIM(name_km) = '' OR LOWER(TRIM(name_km)) = LOWER(TRIM(name_en)))
            ");
            $kmSvcStmt->execute(['ប្តូរប្រេងម៉ាស៊ីន']);
            $updatedKhmerNames += $kmSvcStmt->rowCount();

            // Collect DB references before committing so file moves only touch truly unused files
            $inUseFiles = cloudCleanupCollectReferencedBasenames($pdo, 'services')
                + cloudCleanupCollectReferencedBasenames($pdo, 'products');

            if ($startedTx) {
                $pdo->commit();
            }
        } catch (Throwable $e) {
            if ($startedTx && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            return [
                'success' => false,
                'error' => $e->getMessage(),
            ];
        }

        // 5. Move unused service image files to backup folder (after DB commit + services/products check)
        if (is_dir($servicesDir)) {
            $entries = scandir($servicesDir) ?: [];
            foreach ($entries as $entry) {
                if ($entry === '.' || $entry === '..') {
                    continue;
                }
                $srcPath = $servicesDir . DIRECTORY_SEPARATOR . $entry;
                if (!is_file($srcPath)) {
                    continue;
                }
                if (isset($inUseFiles[$entry])) {
                    continue;
                }
                if (!is_dir($backupDir) && !mkdir($backupDir, 0775, true) && !is_dir($backupDir)) {
                    return [
                        'success' => false,
                        'error' => "Failed to create backup directory: {$backupDir}",
                    ];
                }
                $dstPath = $backupDir . DIRECTORY_SEPARATOR . $entry;
                if (@rename($srcPath, $dstPath)) {
                    $movedFiles[] = $entry;
                }
            }
        }

        return [
            'success' => true,
            'deleted_categories' => $deletedCategories,
            'skipped_categories' => $skippedCategories,
            'synced_base_durations' => $syncedBaseDurations,
            'updated_images' => $updatedImages,
            'cleared_images_count' => $clearedImagesCount,
            'moved_unused_files' => $movedFiles,
            'backup_dir' => $backupDir,
            'oil_change_service_id' => $oilChangeServiceId,
            'linked_product_categories' => $linkedProductCategories,
            'fixed_product_categories' => $fixedProductCategories,
            'linked_spare_part_products' => $linkedSparePartProducts,
            'deleted_test_products' => $deletedTestProducts,
            'updated_khmer_names' => $updatedKhmerNames,
        ];
    }
}

if (PHP_SAPI === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    $rootDir = dirname(__DIR__);
    require_once $rootDir . '/config/app.php';
    require_once $rootDir . '/core/Database.php';

    if (in_array('--allow-main-db', $argv ?? [], true)) {
        Database::allowMainDbCli();
    }

    $pdo = Database::getInstance();
    require_once $rootDir . '/database/migrate_service_work_area.php';
    if (function_exists('migrateServiceWorkArea')) {
        migrateServiceWorkArea(false);
    }

    $result = runCloudServiceCleanup($pdo);
    echo json_encode($result, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES) . PHP_EOL;
    exit(!empty($result['success']) ? 0 : 1);
}
