<?php
declare(strict_types=1);

/**
 * Sprint 2 TDD Suite: Stock Lifecycle, Upload Hardening, Bay/Tech Guards & Security Fixes.
 *
 * Usage:
 *   php tests/test_stock_and_security.php            # MySQL (carwash_db_test)
 *   php tests/test_stock_and_security.php --sqlite   # Temp SQLite DB
 */

$useSqlite = in_array('--sqlite', $argv ?? [], true);
$rootDir = dirname(__DIR__);
$tmpSqlitePath = null;

putenv('CARWASH_DB_NAME=carwash_db_test');
$_ENV['CARWASH_DB_NAME'] = 'carwash_db_test';
$_SERVER['CARWASH_DB_NAME'] = 'carwash_db_test';

require_once $rootDir . '/config/app.php';
require_once $rootDir . '/core/Database.php';
require_once $rootDir . '/core/Helpers.php';
require_once $rootDir . '/core/AuditLogger.php';
require_once $rootDir . '/core/Auth.php';

if ($useSqlite) {
    $tmpSqlitePath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'carwash_sprint2_test_' . getmypid() . '.sqlite';
    @unlink($tmpSqlitePath);
    $sqlitePdo = new PDO('sqlite:' . $tmpSqlitePath, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $sqlitePdo->exec('PRAGMA busy_timeout = 5000');
    $sqlitePdo->exec('PRAGMA foreign_keys = ON');
    Database::setInstance($sqlitePdo);
} else {
    $pdo = Database::getInstance();
    if (Database::getDriver() !== 'mysql') {
        fwrite(STDERR, "ERROR: Expected MySQL driver for carwash_db_test\n");
        exit(2);
    }
    $pdo->exec("DROP DATABASE IF EXISTS `carwash_db_test`");
    $pdo->exec("CREATE DATABASE `carwash_db_test` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    $pdo->exec("USE `carwash_db_test`");
}

require_once $rootDir . '/database/init.php';
require_once $rootDir . '/core/StockControl.php';
require_once $rootDir . '/core/BankTransferControl.php';
require_once $rootDir . '/core/BayManager.php';
require_once $rootDir . '/core/TechnicalManager.php';
require_once $rootDir . '/core/OrderGate.php';

$pdo = Database::getInstance();
$driver = Database::getDriver();
BayManager::ensureTables($pdo);

echo "=== Running Sprint 2 Stock & Security Tests ({$driver}) ===\n";

$passed = 0;
$failed = 0;

function assertTrue(bool $cond, string $label): void {
    global $passed, $failed;
    if ($cond) {
        echo "  [PASS] {$label}\n";
        $passed++;
    } else {
        echo "  [FAIL] {$label}\n";
        $failed++;
    }
}

function assertSameVal($expected, $actual, string $label): void {
    global $passed, $failed;
    if ($expected === $actual) {
        echo "  [PASS] {$label}\n";
        $passed++;
    } else {
        echo "  [FAIL] {$label} (expected " . var_export($expected, true) . ", got " . var_export($actual, true) . ")\n";
        $failed++;
    }
}

// ------------------------------------------------------------
// 1. Oil Care (Product Edit stock lock, headings, bulk restock, low stock)
// ------------------------------------------------------------
$oilCareSrc = (string)file_get_contents($rootDir . '/views/owner/oil_care.php');
// Edit query branch ($pId > 0) must NOT update stock_qty
preg_match('/if\s*\(\$pId\s*>\s*0\)\s*\{(.*?)\}\s*else\s*\{\s*\$stmt\s*=\s*\$pdo->prepare\(\s*"\s*INSERT INTO products/s', $oilCareSrc, $editBranchMatch);
$editBranchCode = $editBranchMatch[1] ?? '';
assertTrue($editBranchCode !== '' && !str_contains($editBranchCode, 'stock_qty ='), 'Product Edit SQL branch does NOT overwrite stock_qty');
assertTrue(str_contains($oilCareSrc, 'Manage Stock') && preg_match('/<h2>\s*Manage Stock\s*<\/h2>/i', $oilCareSrc) === 1, 'Manage Stock view renders explicit <h2>Manage Stock</h2> heading');
assertTrue(preg_match('/\$isLow\s*=\s*\(\$avail\s*>\s*0\s*&&\s*\$avail\s*<=\s*\$minAlert\)/', $oilCareSrc) === 1, 'Low Stock badge respects min_stock_alert without hardcoded <= 10 override');
assertTrue(str_contains($oilCareSrc, 'qr_product_ids'), 'Bulk restock modal passes multiple selected product IDs (qr_product_ids)');
assertTrue(preg_match('/elseif\s*\(\$action\s*===\s*\'receive_stock\'\)\s*\{[^}]*Auth::can\(\'oil_care\.stock\'\)/s', $oilCareSrc) === 1, 'receive_stock verifies Auth::can(\'oil_care.stock\')');
assertTrue(str_contains($oilCareSrc, "Auth::can('oil_care.delete')") && preg_match('/if\s*\(Auth::can\(\'oil_care\.delete\'\)\).*delete_product/s', $oilCareSrc) === 1, 'Delete Product menu item is gated by Auth::can(\'oil_care.delete\')');

// ------------------------------------------------------------
// 2. Settings Upload Hardening (PNG, JPG, WebP only - NO SVG)
// ------------------------------------------------------------
$settingsSrc = (string)file_get_contents($rootDir . '/views/owner/settings.php');
assertTrue(!str_contains($settingsSrc, 'image/svg+xml'), 'Settings Logo & KHQR rejects image/svg+xml MIME and accept attribute');
assertTrue(str_contains($settingsSrc, '$maxBytes = 2 * 1024 * 1024') || preg_match('/\$maxBytes\s*=\s*\d+/', $settingsSrc) === 1, 'Settings Logo & KHQR enforces file size limit');

// ------------------------------------------------------------
// 3. Stock Lifecycle: POS API Reserve -> Commit vs ABA Approve -> Cancel
// ------------------------------------------------------------
$posApiSrc = (string)file_get_contents($rootDir . '/api/pos/index.php');
// Ensure create_order uses StockControl rather than blind direct UPDATE stock_qty = stock_qty - ?
assertTrue(!preg_match('/UPDATE products SET stock_qty = stock_qty - \? WHERE id = \?/', $posApiSrc), 'POS create_order does not blindly subtract stock_qty bypassing StockControl ledger');
assertTrue(str_contains($posApiSrc, 'StockControl::reserveProduct') || str_contains($posApiSrc, 'StockControl::commitOrderStock'), 'POS API integrates StockControl for reserve/commit lifecycle');

// Verify StockControl reservation -> double commit protection / idempotency or workflow
$prodCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'product' AND code = 'engine_oil' LIMIT 1")->fetchColumn();
$pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, reserved_qty, min_stock_alert, is_active) VALUES ('Test 5W30 Oil', 'ប្រេងម៉ាស៊ីន', 'engine_oil', ?, 25.00, 102500, 10, 0, 3, 1)")
    ->execute([$prodCatId]);
$prodId = (int)$pdo->lastInsertId();

// Simulate ABA pending_verification order: reserve 2 units, then approve via BankTransferControl::approveTransfer
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_method, payment_status) VALUES ('ORD-ABA-1', 'Test Cust', '2AB-9999', 'small_car', 50.00, 205000, 'waiting', 'aba', 'pending_verification')")
    ->execute();
$abaOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, product_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'product', 'Test 5W30 Oil', 25.00, 102500, 2)")
    ->execute([$abaOrderId, $prodId]);

// Ensure an active manager user exists for BankTransferControl / pin tests
$mgrPinHash = password_hash('654321', PASSWORD_DEFAULT);
$pdo->prepare("INSERT INTO users (username, full_name, role, status, password_hash, local_pin_hash, must_change_pin) VALUES ('testmgr', 'Test Manager', 'owner', 'active', ?, ?, 0)")
    ->execute([$mgrPinHash, $mgrPinHash]);

$resv = StockControl::reserveProduct($prodId, 2, 'ORD-ABA-1', 1);
assertTrue((bool)($resv['success'] ?? false), 'StockControl::reserveProduct() reserves 2 units');
$afterReserve = $pdo->query("SELECT stock_qty, reserved_qty FROM products WHERE id = {$prodId}")->fetch(PDO::FETCH_ASSOC);
assertSameVal(10, (int)$afterReserve['stock_qty'], 'Physical stock stays 10 on reservation');
assertSameVal(2, (int)$afterReserve['reserved_qty'], 'Reserved stock becomes 2');

BankTransferControl::approveTransfer($abaOrderId, 'testmgr', '654321', 'Approved in test');
$afterApprove = $pdo->query("SELECT stock_qty, reserved_qty FROM products WHERE id = {$prodId}")->fetch(PDO::FETCH_ASSOC);
assertSameVal(8, (int)$afterApprove['stock_qty'], 'ABA approval deducts stock_qty to 8 (not doubled)');
assertSameVal(0, (int)$afterApprove['reserved_qty'], 'ABA approval releases reservation to 0');

// Re-running commitOrderStock on an already-committed order must be idempotent (no second deduction!)
StockControl::commitOrderStock($abaOrderId, 'ORD-ABA-1', 1);
$afterSecondCommit = $pdo->query("SELECT stock_qty, reserved_qty FROM products WHERE id = {$prodId}")->fetch(PDO::FETCH_ASSOC);
assertSameVal(8, (int)$afterSecondCommit['stock_qty'], 'Second commitOrderStock call on same order is idempotent (stock stays 8)');

// Cancelling the committed order via restoreOrReleaseForOrder returns stock once and logs 'returned'
StockControl::restoreOrReleaseForOrder($pdo, $abaOrderId, 'ORD-ABA-1', 1, 'Customer voided order');
$afterRestore = $pdo->query("SELECT stock_qty, reserved_qty FROM products WHERE id = {$prodId}")->fetch(PDO::FETCH_ASSOC);
assertSameVal(10, (int)$afterRestore['stock_qty'], 'restoreOrReleaseForOrder restores committed stock back to 10');
StockControl::restoreOrReleaseForOrder($pdo, $abaOrderId, 'ORD-ABA-1', 1, 'Duplicate cancel');
$afterSecondRestore = $pdo->query("SELECT stock_qty FROM products WHERE id = {$prodId}")->fetchColumn();
assertSameVal(10, (int)$afterSecondRestore, 'Second restoreOrReleaseForOrder on same order is idempotent');

// Cancelling a reserved (unpaid) order releases reserved_qty without changing physical stock
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_method, payment_status) VALUES ('ORD-RSV-1', 'Draft Cust', '2DR-8888', 'small_car', 25.00, 102500, 'waiting', 'cash', 'unpaid')")
    ->execute();
$rsvOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, product_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'product', 'Test 5W30 Oil', 25.00, 102500, 3)")
    ->execute([$rsvOrderId, $prodId]);
StockControl::reserveProduct($prodId, 3, 'ORD-RSV-1', 1);
StockControl::restoreOrReleaseForOrder($pdo, $rsvOrderId, 'ORD-RSV-1', 1, 'Draft abandoned');
$afterRelease = $pdo->query("SELECT stock_qty, reserved_qty FROM products WHERE id = {$prodId}")->fetch(PDO::FETCH_ASSOC);
assertSameVal(10, (int)$afterRelease['stock_qty'], 'Releasing reservation leaves physical stock at 10');
assertSameVal(0, (int)$afterRelease['reserved_qty'], 'Releasing reservation resets reserved_qty to 0');

// ------------------------------------------------------------
// 4. BayManager::receiveFromWash() & TechnicalManager::approvePartsRequest()
// ------------------------------------------------------------
$repairCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'repair' LIMIT 1")->fetchColumn();
$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Test Brake Repair', 'ជួសជុលហ្វ្រាំង', 'repair', ?, 40, 1)")
    ->execute([$repairCatId]);
$brakeSvcId = (int)$pdo->lastInsertId();

// Unpaid order cannot enter Bay 4 via receiveFromWash
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_status) VALUES ('ORD-UNPAID-B4', 'Unpaid Car', '2UP-1111', 'small_car', 10.00, 41000, 'waiting', 'unpaid')")
    ->execute();
$unpaidOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, service_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'repair', 'Test Brake Repair', 10.00, 41000, 1)")
    ->execute([$unpaidOrderId, $brakeSvcId]);
$unpaidRes = BayManager::receiveFromWash($pdo, $unpaidOrderId, 4, 1, 'Mechanic', 'mechanic');
assertTrue(!($unpaidRes['success'] ?? true), 'BayManager::receiveFromWash rejects unpaid order');

// Paid order with 'repair' task moves to in_progress on Bay 4, and concurrent call fails BAY_ALREADY_TAKEN
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_status, receipt_issued_at) VALUES ('ORD-PAID-B4', 'Paid Car', '2PD-2222', 'small_car', 10.00, 41000, 'waiting', 'paid', CURRENT_TIMESTAMP)")
    ->execute();
$paidOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, service_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'repair', 'Test Brake Repair', 10.00, 41000, 1)")
    ->execute([$paidOrderId, $brakeSvcId]);
BayManager::ensureOrderTasks($pdo, $paidOrderId);
$bay4Id = (int)$pdo->query("SELECT id FROM bays WHERE bay_type = 'oil_change' OR bay_number = 4 ORDER BY id ASC LIMIT 1")->fetchColumn();
$recvRes = BayManager::receiveFromWash($pdo, $paidOrderId, $bay4Id, 1, 'Mechanic', 'mechanic');
assertTrue((bool)($recvRes['success'] ?? false), 'BayManager::receiveFromWash admits paid order to Bay 4');
$repairTaskStatus = (string)$pdo->query("SELECT status FROM order_tasks WHERE order_id = {$paidOrderId} AND task_type = 'repair' LIMIT 1")->fetchColumn();
assertSameVal('in_progress', $repairTaskStatus, 'BayManager::receiveFromWash transitions repair task to in_progress');

// ------------------------------------------------------------
// 5. Security Hardening Checks
// ------------------------------------------------------------
// 5a. AuditLogger::getClientIp() ignores untrusted X-Forwarded-For spoofing
$_SERVER['REMOTE_ADDR'] = '203.0.113.10';
$_SERVER['HTTP_X_FORWARDED_FOR'] = '127.0.0.1';
$_SERVER['HTTP_CF_CONNECTING_IP'] = '1.2.3.4';
assertSameVal('203.0.113.10', AuditLogger::getClientIp(), 'AuditLogger::getClientIp ignores spoofed proxy headers from untrusted REMOTE_ADDR');

// 5b. .htaccess blocks views directory
$htaccessSrc = (string)file_get_contents($rootDir . '/.htaccess');
assertTrue(preg_match('/RewriteRule\s+\^\([^)]*\bviews\b/', $htaccessSrc) === 1, '.htaccess blocks direct HTTP access to views/ directory');

// 5c. manual_receipt.php requires authentication
$manualReceiptSrc = (string)file_get_contents($rootDir . '/views/orders/manual_receipt.php');
assertTrue(str_contains($manualReceiptSrc, 'Auth::requireAuth()'), 'views/orders/manual_receipt.php calls Auth::requireAuth()');

// 5d. oil_reminders.php does not call undefined Auth::denyAccess() or csrf_verify()
$oilRemindersSrc = (string)file_get_contents($rootDir . '/views/owner/oil_reminders.php');
assertTrue(!str_contains($oilRemindersSrc, 'Auth::denyAccess()') && !str_contains($oilRemindersSrc, 'csrf_verify()'), 'views/owner/oil_reminders.php has no undefined Auth::denyAccess() or csrf_verify() calls');

// 5e. index.php update_pin updates both local_pin_hash & password_hash + Auth enforces must_change_pin on POS
$indexSrc = (string)file_get_contents($rootDir . '/index.php');
assertTrue(preg_match('/update_pin[\s\S]*local_pin_hash\s*=\s*\?/', $indexSrc) === 1, 'index.php update_pin updates local_pin_hash alongside password_hash');
assertTrue(str_contains($posApiSrc, 'must_change_pin'), 'api/pos/index.php checks must_change_pin during login/session bridge');

// 5f. No duplicate PIN-less reopen_daily_close / reopen_day handler shadowing CashierControl::reopenClosedDay
$reopenHandlerCount = preg_match_all('/if\s*\([^\)]*\$action\s*===\s*[\'"]reopen_(?:daily_close|day)[\'"]/', $posApiSrc);
assertSameVal(1, $reopenHandlerCount, 'api/pos/index.php has only ONE hardened reopen_daily_close / reopen_day handler');

// 5g. change_usd is computed server-side (not trusted from client) & oil_change_logs requires oil service
assertTrue(!preg_match('/\$changeUsd\s*=\s*isset\(\$inputData\[\'change_usd\'\]\)/', $posApiSrc), 'api/pos/index.php does not trust client-supplied change_usd');
assertTrue(preg_match('/\$hasOilChangeService.*INSERT INTO oil_change_logs/s', $posApiSrc) === 1, 'api/pos/index.php only creates oil_change_logs when an oil service was ordered');

// 5h. api/cloud/index.php does not allow unauthenticated test helpers or empty secret
$cloudSrc = (string)file_get_contents($rootDir . '/api/cloud/index.php');
assertTrue(!str_contains($cloudSrc, 'if (!$isTestHelper)'), 'api/cloud/index.php does not bypass authentication via $isTestHelper');
assertTrue(str_contains($cloudSrc, "hash_equals") && preg_match('/empty\(\$cloudSecret\)|\$cloudSecret\s*===\s*\'\'/', $cloudSrc) === 1, 'api/cloud/index.php fails closed when cloud secret or token is missing');

// 5i. public/js/app.js & pos/js/app.js fixes
$pubJsSrc = (string)file_get_contents($rootDir . '/public/js/app.js');
assertTrue(str_contains($pubJsSrc, 'product_catalog') && str_contains($pubJsSrc, 'stock_manage'), 'public/js/app.js live_sync checks product_catalog and stock_manage routes');
assertTrue(!preg_match('/onclick="handleNotifClick\([^"]*\$\{safeUrl\}/', $pubJsSrc), 'public/js/app.js does not interpolate notification link_url into inline onclick JS');

$posJsSrc = (string)file_get_contents($rootDir . '/pos/js/app.js');
assertTrue(!str_contains($posJsSrc, '#${o.order_number}') && str_contains($posJsSrc, 'this.escapeHtml(String(o.order_number'), 'pos/js/app.js escapes order_number in shift/history markup');
assertTrue(!str_contains($posJsSrc, '${o.customer_name') && str_contains($posJsSrc, "this.escapeHtml(o.customer_name || 'Walk-in')"), 'pos/js/app.js escapes customer_name in shift/history markup');

if ($tmpSqlitePath && file_exists($tmpSqlitePath)) {
    @unlink($tmpSqlitePath);
}

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);
