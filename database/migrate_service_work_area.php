<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/core/Database.php';
require_once __DIR__ . '/migrate_helpers.php';

/**
 * Add explicit `work_area` ('wash' | 'technician') to service categories,
 * normalize legacy maintenance/oil services into Basic Maintenance & Repair,
 * and deactivate the misplaced 'parts' service category when unused.
 */
function migrateServiceWorkArea(bool $force = false): bool {
    $pdo = Database::getInstance();
    $isSqlite = (Database::getDriver() === 'sqlite');
    $autoInc = $isSqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT AUTO_INCREMENT PRIMARY KEY';
    $charsetEngine = $isSqlite ? '' : 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

    $pdo->exec("CREATE TABLE IF NOT EXISTS schema_migrations (
        id {$autoInc},
        migration VARCHAR(255) NOT NULL UNIQUE,
        executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) {$charsetEngine}");

    $checkStmt = $pdo->prepare("SELECT COUNT(*) FROM schema_migrations WHERE migration = ?");
    $checkStmt->execute(['migrate_service_work_area']);
    if (!$force && (int)$checkStmt->fetchColumn() > 0) {
        return true;
    }

    // 1. Ensure categories.work_area exists
    $hasWorkArea = false;
    if ($isSqlite) {
        foreach ($pdo->query("PRAGMA table_info(categories)")->fetchAll(PDO::FETCH_ASSOC) as $col) {
            if (($col['name'] ?? '') === 'work_area') {
                $hasWorkArea = true;
                break;
            }
        }
        if (!$hasWorkArea) {
            $pdo->exec("ALTER TABLE categories ADD COLUMN work_area VARCHAR(20) NOT NULL DEFAULT 'wash'");
        }
    } else {
        $hasWorkArea = (bool)$pdo->query("SHOW COLUMNS FROM categories LIKE 'work_area'")->fetch();
        if (!$hasWorkArea) {
            $pdo->exec("ALTER TABLE categories ADD COLUMN work_area VARCHAR(20) NOT NULL DEFAULT 'wash' AFTER type");
        }
    }

    // 2. Backfill work_area on service categories
    $pdo->exec("UPDATE categories SET work_area = 'technician' WHERE type = 'service' AND code IN ('repair', 'maintenance', 'technical', 'oil_change')");
    $pdo->exec("UPDATE categories SET work_area = 'wash' WHERE type = 'service' AND (work_area IS NULL OR work_area = '' OR code IN ('wash', 'washing', 'washing_services', 'detailing', 'care'))");

    // 3. Resolve canonical Wash & Technician service categories
    $washCatId = (int)($pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'wash' LIMIT 1")->fetchColumn() ?: 0);
    $repairCatId = (int)($pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'repair' LIMIT 1")->fetchColumn() ?: 0);

    // 4. Normalize services missing category_id or using legacy category codes
    if ($repairCatId > 0) {
        $pdo->prepare("
            UPDATE services
            SET category = 'repair', category_id = ?
            WHERE category IN ('maintenance', 'technical', 'oil_change')
              AND (category_id IS NULL OR category_id = 0)
        ")->execute([$repairCatId]);

        $pdo->prepare("
            UPDATE services
            SET category_id = ?
            WHERE category = 'repair'
              AND (category_id IS NULL OR category_id = 0)
        ")->execute([$repairCatId]);
    }

    if ($washCatId > 0) {
        $pdo->prepare("
            UPDATE services
            SET category = 'wash', category_id = ?
            WHERE category = 'care'
              AND (category_id IS NULL OR category_id = 0)
        ")->execute([$washCatId]);

        $pdo->prepare("
            UPDATE services
            SET category_id = ?
            WHERE category = 'wash'
              AND (category_id IS NULL OR category_id = 0)
        ")->execute([$washCatId]);
    }

    // 5. Deactivate misplaced 'parts' service category if no active service uses it
    $pdo->exec("
        UPDATE categories
        SET is_active = 0
        WHERE type = 'service'
          AND code = 'parts'
          AND is_active = 1
          AND NOT EXISTS (
              SELECT 1 FROM services s
              WHERE s.is_active = 1
                AND (s.category_id = categories.id OR s.category = categories.code)
          )
    ");

    if ($isSqlite) {
        $pdo->prepare("INSERT OR IGNORE INTO schema_migrations (migration) VALUES (?)")->execute(['migrate_service_work_area']);
    } else {
        $pdo->prepare("INSERT INTO schema_migrations (migration) VALUES (?) ON DUPLICATE KEY UPDATE executed_at = executed_at")->execute(['migrate_service_work_area']);
    }

    migrateLog("Service work_area migration completed successfully.");
    return true;
}

if (php_sapi_name() === 'cli' && isset($argv[0]) && basename($argv[0]) === 'migrate_service_work_area.php') {
    $force = in_array('--force', $argv ?? [], true);
    migrateServiceWorkArea($force);
}
