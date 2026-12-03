<?php
declare(strict_types=1);

/**
 * Automated TDD tests for Services, Service Categories & Wash vs. Technician routing.
 * Usage:
 *   php tests/test_service_routing.php            # runs on MySQL (carwash_db_test)
 *   php tests/test_service_routing.php --sqlite   # runs on isolated temporary SQLite DB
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

if ($useSqlite) {
    $tmpSqlitePath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'carwash_routing_test_' . getmypid() . '.sqlite';
    @unlink($tmpSqlitePath);
    $sqlitePdo = new PDO('sqlite:' . $tmpSqlitePath, null, null, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
    ]);
    $sqlitePdo->exec('PRAGMA busy_timeout = 5000');
    $sqlitePdo->exec('PRAGMA foreign_keys = ON');
    Database::setInstance($sqlitePdo);
    $driverProp = new ReflectionProperty(Database::class, 'driver');
    $driverProp->setAccessible(true);
    $driverProp->setValue(null, 'sqlite');
} else {
    $pdo = Database::getInstance();
    if (Database::getDriver() !== 'mysql') {
        fwrite(STDERR, "ERROR: Expected MySQL driver for carwash_db_test, got " . Database::getDriver() . "\n");
        exit(2);
    }
    // Reset test DB cleanly for deterministic run
    $pdo->exec("DROP DATABASE IF EXISTS `carwash_db_test`");
    $pdo->exec("CREATE DATABASE `carwash_db_test` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    $pdo->exec("USE `carwash_db_test`");
}

require_once $rootDir . '/database/init.php';
require_once $rootDir . '/core/BayManager.php';
require_once $rootDir . '/core/TechnicalManager.php';
if (file_exists($rootDir . '/core/InstallServiceManager.php')) {
    require_once $rootDir . '/core/InstallServiceManager.php';
}

$pdo = Database::getInstance();
$driver = Database::getDriver();
echo "=== Running Service & Routing Tests ({$driver}) ===\n";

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

function assertSameValue($expected, $actual, string $label): void {
    global $passed, $failed;
    if ($expected === $actual) {
        echo "  [PASS] {$label}\n";
        $passed++;
    } else {
        echo "  [FAIL] {$label} (expected " . var_export($expected, true) . ", got " . var_export($actual, true) . ")\n";
        $failed++;
    }
}

// Ensure base tables/migrations ran via init.php
BayManager::ensureTables($pdo);

// 1. Test initDatabase() fast-check exits early on second call
$migLog = $rootDir . '/storage/logs/migration.log';
$sizeBefore = file_exists($migLog) ? filesize($migLog) : 0;
initDatabase(false);
clearstatcache(true, $migLog);
$sizeAfter = file_exists($migLog) ? filesize($migLog) : 0;
assertSameValue($sizeBefore, $sizeAfter, 'initDatabase(false) skips redundant migrations when DB is already initialized');

// 2. Test categories.work_area schema and normalized service data
$hasWorkArea = false;
if ($driver === 'sqlite') {
    foreach ($pdo->query("PRAGMA table_info(categories)")->fetchAll(PDO::FETCH_ASSOC) as $col) {
        if (($col['name'] ?? '') === 'work_area') {
            $hasWorkArea = true;
            break;
        }
    }
} else {
    $hasWorkArea = (bool)$pdo->query("SHOW COLUMNS FROM categories LIKE 'work_area'")->fetch();
}
assertTrue($hasWorkArea, 'categories table has work_area column');

$washCat = $pdo->query("SELECT * FROM categories WHERE type = 'service' AND code = 'wash' LIMIT 1")->fetch(PDO::FETCH_ASSOC);
$repairCat = $pdo->query("SELECT * FROM categories WHERE type = 'service' AND code = 'repair' LIMIT 1")->fetch(PDO::FETCH_ASSOC);
assertSameValue('wash', $washCat['work_area'] ?? null, "Service category 'wash' has work_area = 'wash'");
assertSameValue('technician', $repairCat['work_area'] ?? null, "Service category 'repair' (Basic Maintenance & Repair) has work_area = 'technician'");

// Simulate legacy Oils & Parts service category and Oil Change before normalization
$oilService = $pdo->query("SELECT s.*, c.code AS cat_code, c.work_area AS cat_work_area FROM services s LEFT JOIN categories c ON s.category_id = c.id WHERE LOWER(s.name_en) LIKE '%oil%change%' ORDER BY s.id ASC LIMIT 1")->fetch(PDO::FETCH_ASSOC);
assertTrue((bool)$oilService, 'Oil Change service exists');
if ($oilService) {
    assertSameValue('repair', $oilService['category'] ?? null, "Oil Change belongs to category 'repair' (Basic Maintenance & Repair)");
    assertSameValue((int)($repairCat['id'] ?? 0), (int)($oilService['category_id'] ?? 0), 'Oil Change category_id points to Basic Maintenance & Repair');
    assertSameValue('technician', $oilService['cat_work_area'] ?? null, 'Oil Change category resolves work_area = technician');
}

// Check no active 'parts' service category remains
$activePartsServiceCats = (int)$pdo->query("SELECT COUNT(*) FROM categories WHERE type = 'service' AND code = 'parts' AND is_active = 1")->fetchColumn();
assertSameValue(0, $activePartsServiceCats, "Misplaced 'parts' service category is not active");

// 3. Test InstallServiceManager separation & custom categories
assertTrue(method_exists('InstallServiceManager', 'classifyServiceWorkArea'), 'InstallServiceManager::classifyServiceWorkArea() exists');
if (method_exists('InstallServiceManager', 'classifyServiceWorkArea')) {
    $pdo->prepare("INSERT INTO categories (type, code, name_en, name_km, work_area, is_active) VALUES ('service', 'custom_wash_detail', 'Ceramic Coating', 'កូតសេរ៉ាមិច', 'wash', 1)")->execute();
    $customWashCatId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, is_active) VALUES ('Ceramic Oil-Repel Wash', 'លាងសេរ៉ាមិច', 'custom_wash_detail', ?, 1)")->execute([$customWashCatId]);
    $customWashSvcId = (int)$pdo->lastInsertId();

    $pdo->prepare("INSERT INTO categories (type, code, name_en, name_km, work_area, is_active) VALUES ('service', 'custom_electrical', 'Auto Electrical', 'អគ្គិសនីរថយន្ត', 'technician', 1)")->execute();
    $customTechCatId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, is_active) VALUES ('Alternator Diagnostic', 'ពិនិត្យឌីណាម៉ូ', 'custom_electrical', ?, 1)")->execute([$customTechCatId]);
    $customTechSvcId = (int)$pdo->lastInsertId();

    $techServices = InstallServiceManager::getActiveTechnicianServices($pdo);
    $techIds = array_map(static fn(array $s): int => (int)$s['id'], $techServices);
    assertTrue(!in_array($customWashSvcId, $techIds, true), 'Wash-area service is excluded from technician services even if name contains oil');
    assertTrue(in_array($customTechSvcId, $techIds, true), 'Custom technician-area service is included in technician services');
}

// 4. Test BayManager & TechnicalManager unified routing
// Seed deterministic product + wash/repair services for isolated test assertions
$pdo->prepare("INSERT INTO products (name_en, name_km, category, unit, price_usd, price_khr, stock_qty, is_active) VALUES ('Test Engine Oil', 'ប្រេងម៉ាស៊ីន', 'engine_oil', 'can', 38.00, 155800, 10, 1)")->execute();
$prodId = (int)$pdo->lastInsertId();

$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, is_active) VALUES ('Test Exterior Wash', 'លាងខាងក្រៅ', 'wash', ?, 1)")->execute([(int)$washCat['id']]);
$washSvcId = (int)$pdo->lastInsertId();

$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, is_active) VALUES ('Test Brake Pad Replacement', 'ប្តូរស្បែកហ្វ្រាំង', 'repair', ?, 1)")->execute([(int)$repairCat['id']]);
$brakeSvcId = (int)$pdo->lastInsertId();

// 4a. Product-only order does NOT create bay/tech jobs
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_status, receipt_issued_at) VALUES ('ORD-PROD-1', 'Test Customer', '2AA-0001', 'small_car', 38.00, 155800, 'waiting', 'paid', CURRENT_TIMESTAMP)")->execute();
$prodOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, service_id, product_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, NULL, ?, 'product', 'Test Engine Oil', 38.00, 155800, 1)")->execute([$prodOrderId, $prodId]);
assertTrue(!BayManager::isTechnicalOrder(['id' => $prodOrderId], $pdo), 'Product-only engine oil order is NOT classified as a technical bay order');
assertSameValue(0, count(BayManager::ensureOrderTasks($pdo, $prodOrderId)), 'Product-only order creates 0 order_tasks');

// 4b. Non-oil technician service (Brake Pad Replacement) + Wash (Mixed order)
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_status, receipt_issued_at) VALUES ('ORD-MIX-1', 'Test Customer', '2AA-0002', 'small_car', 18.50, 75850, 'waiting', 'paid', CURRENT_TIMESTAMP)")->execute();
$mixOrderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, service_id, product_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, NULL, 'service', 'Test Exterior Wash', 3.50, 14350, 1)")->execute([$mixOrderId, $washSvcId]);
$pdo->prepare("INSERT INTO order_items (order_id, service_id, product_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, NULL, 'repair', 'Test Brake Pad Replacement', 15.00, 61500, 1)")->execute([$mixOrderId, $brakeSvcId]);

$mixTasks = BayManager::ensureOrderTasks($pdo, $mixOrderId);
$taskTypes = array_column($mixTasks, 'task_type');
assertTrue(in_array('wash', $taskTypes, true), 'Mixed wash+brake order creates a wash task');
assertTrue(in_array('repair', $taskTypes, true) && !in_array('oil_change', $taskTypes, true), "Non-oil technician service creates task_type = 'repair' (not 'oil_change')");
assertTrue(BayManager::isBaySkillCompatible('oil_only', 'repair'), "Bay 4 ('oil_only') accepts task_type = 'repair'");

// TechnicalManager::ensureJobOrder() must NOT cancel BayManager's repair task
TechnicalManager::ensureJobOrder($pdo, $mixOrderId, 1, 'Tech');
$afterTechTasks = $pdo->query("SELECT task_type, status FROM order_tasks WHERE order_id = {$mixOrderId}")->fetchAll(PDO::FETCH_ASSOC);
$repairTasksActive = array_filter($afterTechTasks, static fn(array $t): bool => $t['task_type'] === 'repair' && $t['status'] !== 'cancelled');
assertSameValue(1, count($repairTasksActive), "TechnicalManager::ensureJobOrder() preserves the 'repair' task without cancelling it");

// Simulate Washer completing 5 steps + handover to tech
$washBayId = (int)$pdo->query("SELECT id FROM bays WHERE bay_type = 'wash' ORDER BY bay_number ASC LIMIT 1")->fetchColumn();
$assignRes = BayManager::assignCarToBay($pdo, $washBayId, $mixOrderId, 1, 'Washer', 'washer');
assertTrue((bool)($assignRes['success'] ?? false), 'Mixed wash+brake order can start in Wash Bay');
for ($step = 1; $step <= 5; $step++) {
    $stepRes = BayManager::updateWasherStep($pdo, $washBayId, $mixOrderId, 'advance', 1, 'Washer', 'washer');
    assertTrue((bool)($stepRes['success'] ?? false), "Washer step {$step}/5 succeeds");
}
$handoverRes = BayManager::handoverWasherJobToTech($pdo, $washBayId, $mixOrderId, 1, 'Washer', 'washer');
assertTrue((bool)($handoverRes['success'] ?? false), 'Washer handover to Tech succeeds');

$mixOrderAfter = $pdo->query("SELECT status, repair_status, bay_id FROM orders WHERE id = {$mixOrderId}")->fetch(PDO::FETCH_ASSOC);
assertSameValue('waiting', $mixOrderAfter['status'] ?? null, 'Mixed wash+repair order stays waiting (not prematurely finished) after wash handover');
assertSameValue('waiting_tech', $mixOrderAfter['repair_status'] ?? null, 'Mixed wash+repair order enters waiting_tech after wash handover');

if ($tmpSqlitePath && file_exists($tmpSqlitePath)) {
    @unlink($tmpSqlitePath);
}

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);
