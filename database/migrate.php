<?php
declare(strict_types=1);

require_once dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/core/Database.php';
require_once __DIR__ . '/migrate_helpers.php';
require_once __DIR__ . '/init.php';
require_once __DIR__ . '/migrate_categories.php';
require_once __DIR__ . '/migrate_loyalty.php';
require_once __DIR__ . '/migrate_roles.php';
require_once __DIR__ . '/migrate_pos_device_sales.php';
require_once __DIR__ . '/migrate_bays_queue.php';
require_once __DIR__ . '/migrate_foundation.php';
require_once __DIR__ . '/migrate_cashier_controls.php';
require_once __DIR__ . '/migrate_bank_stock_controls.php';
require_once __DIR__ . '/migrate_crm_membership_reminders.php';
require_once __DIR__ . '/migrate_pos_sessions.php';
require_once __DIR__ . '/migrate_receipt_printed.php';
require_once __DIR__ . '/migrate_pos_devices.php';
require_once __DIR__ . '/migrate_order_cancel_audit.php';
require_once __DIR__ . '/migrate_revoke_cashier_cancel.php';
require_once __DIR__ . '/migrate_immutable_ledgers.php';
require_once __DIR__ . '/migrate_cancel_reasons.php';
require_once __DIR__ . '/migrate_drawer_events_compatibility.php';
require_once __DIR__ . '/migrate_cashier_sessions_compatibility.php';
require_once __DIR__ . '/migrate_profit_permission.php';
require_once __DIR__ . '/migrate_oil_change_status.php';
require_once __DIR__ . '/migrate_slip_print_tokens.php';
require_once __DIR__ . '/migrate_service_part_requirements.php';
require_once __DIR__ . '/migrate_product_category_install_service.php';
require_once __DIR__ . '/migrate_service_work_area.php';

/**
 * Run and verify all database schema migrations.
 * Safe to call from CLI or Settings.
 * Never outputs text to web pages.
 */
function runMigrations(bool $force = false): array {
    $pdo = Database::getInstance();
    $driver = Database::getDriver();
    $isSqlite = ($driver === 'sqlite');
    $autoInc = $isSqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT AUTO_INCREMENT PRIMARY KEY';
    $charsetEngine = $isSqlite ? '' : 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

    try {
        // 0. Ensure schema_migrations table exists
        $pdo->exec("CREATE TABLE IF NOT EXISTS schema_migrations (
            id {$autoInc},
            migration VARCHAR(255) NOT NULL UNIQUE,
            executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
        ) {$charsetEngine}");

        // 1. orders & customers base columns
        if (!$isSqlite) {
            $orderCols = $pdo->query("SHOW COLUMNS FROM orders")->fetchAll(PDO::FETCH_COLUMN);
            if (!in_array('cancel_reason', $orderCols, true)) {
                $pdo->exec("ALTER TABLE orders ADD COLUMN cancel_reason VARCHAR(255) NULL AFTER notes");
                migrateLog("Added 'cancel_reason' to orders table.");
            }
            if (!in_array('cancelled_at', $orderCols, true)) {
                $pdo->exec("ALTER TABLE orders ADD COLUMN cancelled_at DATETIME NULL AFTER paid_at");
                migrateLog("Added 'cancelled_at' to orders table.");
            }

            $custCols = $pdo->query("SHOW COLUMNS FROM customers")->fetchAll(PDO::FETCH_COLUMN);
            if (!in_array('status', $custCols, true)) {
                $pdo->exec("ALTER TABLE customers ADD COLUMN status VARCHAR(20) DEFAULT 'active' AFTER membership_level");
                $pdo->exec("UPDATE customers SET status = 'active' WHERE status IS NULL OR status = ''");
                migrateLog("Added 'status' to customers table.");
            }
        }

        // Record base_migrations
        if ($isSqlite) {
            $pdo->prepare("INSERT OR IGNORE INTO schema_migrations (migration) VALUES (?)")->execute(['base_migrations']);
        } else {
            $pdo->prepare("INSERT INTO schema_migrations (migration) VALUES (?) ON DUPLICATE KEY UPDATE executed_at = executed_at")->execute(['base_migrations']);
        }

        // 2. Modular migrations
        migrateCategories($force);
        migrateLoyalty($force);
        migrateRoles($force);
        migratePosDeviceSales($force);
        migrateBaysQueue($force);
        migrateFoundation($force);
        migrateCashierControls($force);
        migrate_bank_stock_controls($force);
        migrateCrmMembershipReminders($force);
        migratePosSessions($force);
        migrateReceiptPrinted($force);
        migrate_pos_devices();
        migrateOrderCancelAudit($force);
        migrateRevokeCashierCancel($force);
        migrateCancelReasons($force);
        migrateDrawerEventsCompatibility($force);
        migrateCashierSessionsCompatibility($force);
        migrateProfitPermission($force);
        migrate_oil_change_status($pdo);
        migrateSlipPrintTokens($force);
        migrateServicePartRequirements($force);
        migrateProductCategoryInstallService();
        migrateServiceWorkArea($force);
        $immSuccess = migrateImmutableLedgers($force, $pdo);
        if (!$immSuccess) {
            throw new RuntimeException("Immutable ledger triggers verification failed. Migration halted to prevent unprotected database operation.");
        }

        // Record init_database as well
        if ($isSqlite) {
            $pdo->prepare("INSERT OR IGNORE INTO schema_migrations (migration) VALUES (?)")->execute(['init_database']);
        } else {
            $pdo->prepare("INSERT INTO schema_migrations (migration) VALUES (?) ON DUPLICATE KEY UPDATE executed_at = executed_at")->execute(['init_database']);
        }

        // Clear any previous migration error from settings
        try {
            $pdo->prepare("DELETE FROM settings WHERE setting_key = 'migration_last_error'")->execute();
        } catch (Throwable $t) {}

        migrateLog("All migrations applied successfully.");
        return [
            'success' => true,
            'message' => 'All database schema migrations ran successfully and are up to date.'
        ];
    } catch (Throwable $e) {
        $errDetail = $e->getMessage();
        $logDir = dirname(__DIR__) . '/storage/logs';
        if (!is_dir($logDir)) {
            @mkdir($logDir, 0755, true);
        }
        @file_put_contents($logDir . '/migration_error.log', "[" . date('Y-m-d H:i:s') . "] Migration error: {$errDetail}" . PHP_EOL . $e->getTraceAsString() . PHP_EOL, FILE_APPEND | LOCK_EX);
        migrateLog("Migration failed: {$errDetail}", 'ERROR');

        // Store last error in settings for Owner notification
        try {
            $insErr = $pdo->prepare($isSqlite
                ? "INSERT OR REPLACE INTO settings (setting_key, setting_value) VALUES ('migration_last_error', ?)"
                : "INSERT INTO settings (setting_key, setting_value) VALUES ('migration_last_error', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)"
            );
            $insErr->execute([$errDetail]);
        } catch (Throwable $t) {}

        return [
            'success' => false,
            'error'   => $errDetail
        ];
    }
}

if (php_sapi_name() === 'cli' && basename(__FILE__) === basename($_SERVER['SCRIPT_FILENAME'] ?? '')) {
    $pdo = Database::getInstance();
    $targetDb = $pdo->query("SELECT DATABASE()")->fetchColumn() ?: 'unknown';
    echo "====================================================================\n";
    echo "DATABASE MIGRATION RUNNER\n";
    echo "Target Database: [{$targetDb}]\n";
    echo "====================================================================\n";

    // Detect waiting updates
    $executed = [];
    try {
        $executed = $pdo->query("SELECT migration FROM schema_migrations")->fetchAll(PDO::FETCH_COLUMN) ?: [];
    } catch (Throwable $e) {}

    $allKnown = [
        'migrate_cancel_reasons' => 'Order cancellation reason codes & indexes',
        'migrate_drawer_events_compatibility' => 'Drawer events cash movement columns & indexes',
        'migrate_cashier_sessions_compatibility' => 'Cashier shifts needs_review & review_reason',
        'migrate_profit_permission' => 'Profit viewing permission (reports.view_profit)',
        'migrate_oil_change_status' => 'Oil change logs status column & vehicle indexes',
        'migrate_slip_print_tokens' => 'One-time slip print tickets table (hashed tokens)',
    ];

    $pending = [];
    foreach ($allKnown as $migKey => $desc) {
        if (!in_array($migKey, $executed, true)) {
            $pending[] = "  * [PENDING] {$migKey} ({$desc})";
        }
    }

    if (!empty($pending)) {
        echo "Waiting updates detected (" . count($pending) . "):\n";
        echo implode("\n", $pending) . "\n\n";
    } else {
        echo "No waiting updates detected. Verifying all schemas are up to date...\n\n";
    }

    $res = runMigrations();
    if (!$res['success']) {
        echo "\n[ERROR] Migration failed: " . ($res['error'] ?? 'Unknown error') . "\n";
        exit(1);
    }
    echo "\n[SUCCESS] {$res['message']}\n";
    exit(0);
}
