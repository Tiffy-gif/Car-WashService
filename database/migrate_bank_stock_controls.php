<?php
declare(strict_types=1);

require_once __DIR__ . '/../config/app.php';
require_once __DIR__ . '/../core/Database.php';
require_once __DIR__ . '/migrate_helpers.php';

function migrate_bank_stock_controls(bool $force = false): bool {
    $pdo = Database::getInstance();
    $driver = Database::getDriver();
    $isSqlite = ($driver === 'sqlite');
    $autoInc = $isSqlite ? 'INTEGER PRIMARY KEY AUTOINCREMENT' : 'INT AUTO_INCREMENT PRIMARY KEY';
    $charsetEngine = $isSqlite ? '' : 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci';

    // 0. Ensure schema_migrations table exists
    $pdo->exec("CREATE TABLE IF NOT EXISTS schema_migrations (
        id {$autoInc},
        migration VARCHAR(255) NOT NULL UNIQUE,
        executed_at DATETIME DEFAULT CURRENT_TIMESTAMP
    ) {$charsetEngine}");

    // Check if migration has already been executed
    $checkStmt = $pdo->prepare("SELECT COUNT(*) FROM schema_migrations WHERE migration = ?");
    $checkStmt->execute(['migrate_bank_stock_controls']);
    if (!$force && (int)$checkStmt->fetchColumn() > 0) {
        migrateLog("Migration 'migrate_bank_stock_controls' has already been executed. Skipping.");
        return true;
    }

    migrateLog("Running Bank Transfer Approval & Stock Control Migration...");

    // DESCRIBE and ALTER ... AFTER are MySQL-specific. Support the SQLite
    // development database with PRAGMA and portable ALTER statements.
    $getColumns = static function (string $table) use ($pdo, $isSqlite): array {
        if ($isSqlite) {
            $quoted = str_replace('"', '""', $table);
            $rows = $pdo->query('PRAGMA table_info("' . $quoted . '")')->fetchAll(PDO::FETCH_ASSOC);
            return array_map(static fn(array $row): string => (string)$row['name'], $rows);
        }
        return $pdo->query("DESCRIBE `{$table}`")->fetchAll(PDO::FETCH_COLUMN);
    };
    $addColumn = static function (string $table, string $column, string $definition, ?string $after = null) use ($pdo, $isSqlite): void {
        $position = (!$isSqlite && $after !== null) ? " AFTER `{$after}`" : '';
        $pdo->exec("ALTER TABLE `{$table}` ADD COLUMN `{$column}` {$definition}{$position}");
    };

    // 1. Add columns to orders table
    $orderCols = $getColumns('orders');

    if (!in_array('bank_slip_image', $orderCols, true)) {
        $addColumn('orders', 'bank_slip_image', 'VARCHAR(255) DEFAULT NULL', 'payment_ref');
        $orderCols[] = 'bank_slip_image';
        migrateLog("  - Added bank_slip_image to orders");
    }

    if (!in_array('bank_slip_uploaded_at', $orderCols, true)) {
        $addColumn('orders', 'bank_slip_uploaded_at', 'DATETIME DEFAULT NULL', 'bank_slip_image');
        $orderCols[] = 'bank_slip_uploaded_at';
        migrateLog("  - Added bank_slip_uploaded_at to orders");
    }

    if (!in_array('payment_verified_by_id', $orderCols, true)) {
        $addColumn('orders', 'payment_verified_by_id', 'INT DEFAULT NULL', 'bank_slip_uploaded_at');
        $orderCols[] = 'payment_verified_by_id';
        migrateLog("  - Added payment_verified_by_id to orders");
    }

    if (!in_array('payment_verified_by_name', $orderCols, true)) {
        $addColumn('orders', 'payment_verified_by_name', 'VARCHAR(100) DEFAULT NULL', 'payment_verified_by_id');
        $orderCols[] = 'payment_verified_by_name';
        migrateLog("  - Added payment_verified_by_name to orders");
    }

    if (!in_array('payment_verified_at', $orderCols, true)) {
        $addColumn('orders', 'payment_verified_at', 'DATETIME DEFAULT NULL', 'payment_verified_by_name');
        $orderCols[] = 'payment_verified_at';
        migrateLog("  - Added payment_verified_at to orders");
    }

    if (!in_array('payment_rejection_reason', $orderCols, true)) {
        $addColumn('orders', 'payment_rejection_reason', 'VARCHAR(255) DEFAULT NULL', 'payment_verified_at');
        $orderCols[] = 'payment_rejection_reason';
        migrateLog("  - Added payment_rejection_reason to orders");
    }

    if (!in_array('paper_receipt_fallback', $orderCols, true)) {
        $addColumn('orders', 'paper_receipt_fallback', 'TINYINT(1) DEFAULT 0', 'payment_rejection_reason');
        $orderCols[] = 'paper_receipt_fallback';
        migrateLog("  - Added paper_receipt_fallback to orders");
    }

    if (!in_array('paper_receipt_authorized_by', $orderCols, true)) {
        $addColumn('orders', 'paper_receipt_authorized_by', 'VARCHAR(100) DEFAULT NULL', 'paper_receipt_fallback');
        $orderCols[] = 'paper_receipt_authorized_by';
        migrateLog("  - Added paper_receipt_authorized_by to orders");
    }

    // 2. Add columns to products table
    $productCols = $getColumns('products');
    if (!in_array('reserved_qty', $productCols, true)) {
        $addColumn('products', 'reserved_qty', 'INT DEFAULT 0', 'stock_qty');
        migrateLog("  - Added reserved_qty to products");
    }

    // 3. Add columns to stock_movements table
    $stockCols = $getColumns('stock_movements');
    $addedProdName = false;
    if (!in_array('product_name', $stockCols, true)) {
        $addColumn('stock_movements', 'product_name', 'VARCHAR(150) DEFAULT NULL', 'product_id');
        migrateLog("  - Added product_name to stock_movements");
        $addedProdName = true;
    }

    if (!in_array('performer_name', $stockCols, true)) {
        $addColumn('stock_movements', 'performer_name', 'VARCHAR(100) DEFAULT NULL', 'performed_by');
        migrateLog("  - Added performer_name to stock_movements");
    }

    // Backfill product_name in stock_movements if newly added
    if ($addedProdName) {
        try {
            if ($isSqlite) {
                $pdo->exec("UPDATE stock_movements SET product_name = (SELECT p.name_en FROM products p WHERE p.id = stock_movements.product_id) WHERE (product_name IS NULL OR product_name = '') AND EXISTS (SELECT 1 FROM products p WHERE p.id = stock_movements.product_id)");
            } else {
                $pdo->exec("UPDATE stock_movements sm JOIN products p ON sm.product_id = p.id SET sm.product_name = p.name_en WHERE sm.product_name IS NULL OR sm.product_name = ''");
            }
        } catch (Throwable $t) {
            // Ignored if table is protected by immutable trigger
        }
    }

    // 4. Ensure uploads/bank_slips directory exists
    $slipDir = dirname(__DIR__) . '/public/uploads/bank_slips';
    if (!is_dir($slipDir)) {
        @mkdir($slipDir, 0755, true);
    }

    // Add .htaccess to disallow executing php scripts in uploads/bank_slips
    $htaccessFile = $slipDir . '/.htaccess';
    if (!file_exists($htaccessFile)) {
        @file_put_contents($htaccessFile, "<FilesMatch \"\\.(php|phtml|php5|php7|phar)$\">\n    Deny from all\n</FilesMatch>\n");
    }

    // 5. Record migration in schema_migrations
    if ($isSqlite) {
        $pdo->prepare("INSERT OR IGNORE INTO schema_migrations (migration) VALUES (?)")->execute(['migrate_bank_stock_controls']);
    } else {
        $pdo->prepare("INSERT INTO schema_migrations (migration) VALUES (?) ON DUPLICATE KEY UPDATE executed_at = executed_at")->execute(['migrate_bank_stock_controls']);
    }

    migrateLog("Bank Transfer Approval & Stock Control Migration completed successfully!");
    return true;
}

if (php_sapi_name() === 'cli' && realpath($_SERVER['SCRIPT_FILENAME'] ?? '') === __FILE__) {
    migrate_bank_stock_controls();
}
