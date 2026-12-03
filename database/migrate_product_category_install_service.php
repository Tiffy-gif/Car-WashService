<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/core/Database.php';

function migrateProductCategoryInstallService(): bool {
    $pdo = Database::getInstance();
    $isSqlite = Database::getDriver() === 'sqlite';

    $hasColumn = static function (string $table, string $column) use ($pdo, $isSqlite): bool {
        if ($isSqlite) {
            $columns = $pdo->query("PRAGMA table_info({$table})")->fetchAll(PDO::FETCH_ASSOC);
            foreach ($columns as $info) {
                if (($info['name'] ?? '') === $column) return true;
            }
            return false;
        }
        $stmt = $pdo->query("SHOW COLUMNS FROM {$table} LIKE " . $pdo->quote($column));
        return (bool)$stmt->fetch(PDO::FETCH_ASSOC);
    };

    foreach (['categories', 'products'] as $table) {
        if (!$hasColumn($table, 'install_service_id')) {
            $pdo->exec("ALTER TABLE {$table} ADD COLUMN install_service_id INT NULL DEFAULT NULL");
        }
    }

    // Keep the standard oil-change installation service available to POS and
    // technician workflows, even on databases created before the service seed.
    $repairCatId = (int)($pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'repair' LIMIT 1")->fetchColumn() ?: 0);
    $oilServiceStmt = $pdo->query("SELECT id, category, category_id FROM services WHERE LOWER(name_en) LIKE '%oil%change%' ORDER BY id ASC LIMIT 1");
    $oilServiceRow = $oilServiceStmt->fetch(PDO::FETCH_ASSOC);
    $oilServiceId = (int)($oilServiceRow['id'] ?? 0);
    if ($oilServiceId > 0) {
        if ($repairCatId > 0 && empty($oilServiceRow['category_id']) && in_array($oilServiceRow['category'] ?? '', ['maintenance', 'repair', ''], true)) {
            $pdo->prepare("UPDATE services SET is_active = 1, category = 'repair', category_id = ? WHERE id = ?")->execute([$repairCatId, $oilServiceId]);
        } else {
            $pdo->prepare("UPDATE services SET is_active = 1 WHERE id = ?")->execute([$oilServiceId]);
        }
    } else {
        $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, description, icon, is_active) VALUES (?, ?, 'repair', ?, ?, 'fa-oil-can', 1)")
            ->execute(['Oil Change', 'Oil Change', $repairCatId > 0 ? $repairCatId : null, 'Oil and filter installation by a technician']);
        $oilServiceId = (int)$pdo->lastInsertId();
    }

    if ($oilServiceId > 0) {
        $defaults = [
            'motorbike' => [3.00, 20],
            'small_car' => [10.00, 30],
            'suv_pickup' => [15.00, 30],
            'van_truck' => [20.00, 30],
        ];
        $priceCheck = $pdo->prepare('SELECT id FROM service_prices WHERE service_id = ? AND vehicle_type = ? LIMIT 1');
        $priceInsert = $pdo->prepare('INSERT INTO service_prices (service_id, vehicle_type, price_usd, price_khr, estimated_minutes) VALUES (?, ?, ?, ?, ?)');
        foreach ($defaults as $vehicleType => [$price, $minutes]) {
            $priceCheck->execute([$oilServiceId, $vehicleType]);
            if (!$priceCheck->fetchColumn()) {
                $priceInsert->execute([$oilServiceId, $vehicleType, $price, (int)round($price * 4100), $minutes]);
            }
        }
    }

    // Record only after both schema and default service setup succeed.
    if ($isSqlite) {
        $pdo->prepare('INSERT OR IGNORE INTO schema_migrations (migration) VALUES (?)')
            ->execute(['migrate_product_category_install_service']);
    } else {
        $pdo->prepare('INSERT INTO schema_migrations (migration) VALUES (?) ON DUPLICATE KEY UPDATE executed_at = executed_at')
            ->execute(['migrate_product_category_install_service']);
    }

    return true;
}

