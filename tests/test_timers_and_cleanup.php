<?php
declare(strict_types=1);

/**
 * TDD tests for:
 *  1. Per-vehicle service_prices.estimated_minutes timers (no multiplier, summed per bay)
 *  2. Idempotent cloud cleanup script (Hell / Oils & Parts removal, base time sync, photo fix/backup, Engine Oil / Oil Filter linking)
 *
 * Usage:
 *   php tests/test_timers_and_cleanup.php            # MySQL (carwash_db_test)
 *   php tests/test_timers_and_cleanup.php --sqlite   # Temp SQLite DB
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
    $tmpSqlitePath = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'carwash_timers_test_' . getmypid() . '.sqlite';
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
require_once $rootDir . '/core/BayManager.php';
require_once $rootDir . '/core/SmartQueueEngine.php';
require_once $rootDir . '/core/InstallServiceManager.php';
if (file_exists($rootDir . '/scripts/cloud_service_cleanup.php')) {
    require_once $rootDir . '/scripts/cloud_service_cleanup.php';
}

$pdo = Database::getInstance();
$driver = Database::getDriver();
BayManager::ensureTables($pdo);

echo "=== Running Timer & Cleanup Tests ({$driver}) ===\n";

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
// 1. Timer tests (per-vehicle time, no multiplier, summed per bay)
// ------------------------------------------------------------
$washCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'wash' LIMIT 1")->fetchColumn();
$repairCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'service' AND code = 'repair' LIMIT 1")->fetchColumn();

$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Timer Wash A', 'លាង A', 'wash', ?, 10, 1)")->execute([$washCatId]);
$svcA = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Timer Wash B', 'លាង B', 'wash', ?, 12, 1)")->execute([$washCatId]);
$svcB = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Timer Tech C', 'ជួសជុល C', 'repair', ?, 15, 1)")->execute([$repairCatId]);
$svcC = (int)$pdo->lastInsertId();

$priceIns = $pdo->prepare("INSERT INTO service_prices (service_id, vehicle_type, price_usd, price_khr, estimated_minutes) VALUES (?, ?, ?, ?, ?)");
foreach (['motorbike' => 15, 'small_car' => 30, 'suv_pickup' => 45, 'van_truck' => 50] as $vt => $mins) {
    $priceIns->execute([$svcA, $vt, 5.00, 20500, $mins]);
}
foreach (['motorbike' => 10, 'small_car' => 20, 'suv_pickup' => 25, 'van_truck' => 30] as $vt => $mins) {
    $priceIns->execute([$svcB, $vt, 4.00, 16400, $mins]);
}
foreach (['motorbike' => 20, 'small_car' => 35, 'suv_pickup' => 40, 'van_truck' => 45] as $vt => $mins) {
    $priceIns->execute([$svcC, $vt, 10.00, 41000, $mins]);
}

assertSameVal(1.0, SmartQueueEngine::getVehicleMultiplier($pdo, 'suv_pickup'), 'Vehicle multiplier is disabled (1.0 for suv_pickup)');
assertSameVal(1.0, SmartQueueEngine::getVehicleMultiplier($pdo, 'motorbike'), 'Vehicle multiplier is disabled (1.0 for motorbike)');

$calcSingle = SmartQueueEngine::calculateEstimatedDuration($pdo, [$svcA], 'suv_pickup');
assertSameVal(45, (int)$calcSingle['total_estimated_minutes'], 'Single service uses suv_pickup per-vehicle time (45m, no multiplier)');

$calcMulti = SmartQueueEngine::calculateEstimatedDuration($pdo, [$svcA, $svcB], 'suv_pickup');
assertSameVal(70, (int)$calcMulti['total_estimated_minutes'], 'Multiple services sum per-vehicle times (45 + 25 = 70m)');

// Create mixed order with 2 wash services (45m + 25m) and 1 tech service (40m) on suv_pickup
$pdo->prepare("INSERT INTO orders (order_number, customer_name, plate_number, vehicle_type, total_usd, total_khr, status, payment_status, receipt_issued_at) VALUES ('ORD-TMR-1', 'Timer Test', '2TT-1001', 'suv_pickup', 19.00, 77900, 'waiting', 'paid', CURRENT_TIMESTAMP)")->execute();
$orderId = (int)$pdo->lastInsertId();
$pdo->prepare("INSERT INTO order_items (order_id, service_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'service', 'Timer Wash A', 5.00, 20500, 1)")->execute([$orderId, $svcA]);
$pdo->prepare("INSERT INTO order_items (order_id, service_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'service', 'Timer Wash B', 4.00, 16400, 1)")->execute([$orderId, $svcB]);
$pdo->prepare("INSERT INTO order_items (order_id, service_id, item_type, service_name, price_usd, price_khr, qty) VALUES (?, ?, 'repair', 'Timer Tech C', 10.00, 41000, 1)")->execute([$orderId, $svcC]);

assertTrue(method_exists('SmartQueueEngine', 'calculateOrderBayDuration'), 'SmartQueueEngine::calculateOrderBayDuration() exists');
if (method_exists('SmartQueueEngine', 'calculateOrderBayDuration')) {
    assertSameVal(70, SmartQueueEngine::calculateOrderBayDuration($pdo, $orderId, 'wash'), 'Wash bay timer sums wash services for suv_pickup (45 + 25 = 70m)');
    assertSameVal(40, SmartQueueEngine::calculateOrderBayDuration($pdo, $orderId, 'technician'), 'Technician bay timer sums tech services for suv_pickup (40m)');
}

// Assign order to Wash Bay and check target_duration_minutes
$washBayId = (int)$pdo->query("SELECT id FROM bays WHERE bay_type = 'wash' ORDER BY bay_number ASC LIMIT 1")->fetchColumn();
BayManager::ensureOrderTasks($pdo, $orderId);
$assignWash = BayManager::assignCarToBay($pdo, $washBayId, $orderId, 1, 'Washer', 'washer');
assertTrue((bool)($assignWash['success'] ?? false), 'Order enters Wash Bay');
$baysAfterWash = BayManager::getAllBays($pdo);
$busyWashBay = null;
foreach ($baysAfterWash as $b) {
    if ((int)$b['id'] === $washBayId) $busyWashBay = $b;
}
assertSameVal(70, (int)($busyWashBay['current_car']['target_duration_minutes'] ?? 0), 'Wash Bay target_duration_minutes uses summed wash per-vehicle times (70m)');

// ------------------------------------------------------------
// 2. Cloud cleanup script tests (categories, images, base_time, install links)
// ------------------------------------------------------------
assertTrue(function_exists('runCloudServiceCleanup'), 'runCloudServiceCleanup() exists in scripts/cloud_service_cleanup.php');
if (function_exists('runCloudServiceCleanup')) {
    // Seed Hell & Oils & Parts service categories (unused) + swapped images
    $pdo->prepare("INSERT INTO categories (type, work_area, code, name_en, name_km, is_active) VALUES ('service', 'wash', 'hell', 'Hell', 'Hell', 0)")->execute();
    $pdo->prepare("INSERT INTO categories (type, work_area, code, name_en, name_km, is_active) VALUES ('service', 'wash', 'parts', 'Oils & Parts', 'Oils & Parts', 0)")->execute();

    // Seed Exterior Wash, Engine Bay Wash, Full Wash, Brake Pad Replacement with swapped photos
    $tmpUploads = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'carwash_svc_uploads_' . getmypid();
    $tmpBackup = sys_get_temp_dir() . DIRECTORY_SEPARATOR . 'carwash_svc_backup_' . getmypid();
    @mkdir($tmpUploads, 0777, true);
    @mkdir($tmpBackup, 0777, true);

    $engineImg600 = 'svc_eb85fc94f4c2_1794816076_600.webp';
    $engineImg200 = 'svc_eb85fc94f4c2_1794816076_200.webp';
    $brakeImg600 = 'svc_8531fd86101b_1794848203_600.webp';
    $brakeImg200 = 'svc_8531fd86101b_1794848203_200.webp';
    $scentImg600 = 'svc_c8e1b1154c1e_1794848231_600.webp';
    $scentImg200 = 'svc_c8e1b1154c1e_1794848231_200.webp';
    foreach ([$engineImg600, $engineImg200, $brakeImg600, $brakeImg200, $scentImg600, $scentImg200] as $fn) {
        file_put_contents($tmpUploads . DIRECTORY_SEPARATOR . $fn, 'dummy-' . $fn);
    }

    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, image_path, thumb_path, is_active) VALUES ('Exterior Wash', 'លាងខាងក្រៅ', 'wash', ?, 99, ?, ?, 1)")
        ->execute([$washCatId, 'public/uploads/services/' . $engineImg600, 'public/uploads/services/' . $engineImg200]);
    $extWashId = (int)$pdo->lastInsertId();
    $priceIns->execute([$extWashId, 'small_car', 3.50, 14350, 30]);

    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, image_path, thumb_path, is_active) VALUES ('Full Wash (Exterior + Interior)', 'លាងពេញលេញ', 'wash', ?, 18, ?, ?, 1)")
        ->execute([$washCatId, 'public/uploads/services/' . $brakeImg600, 'public/uploads/services/' . $brakeImg200]);
    $fullWashId = (int)$pdo->lastInsertId();
    $priceIns->execute([$fullWashId, 'small_car', 6.00, 24600, 40]);

    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, image_path, thumb_path, is_active) VALUES ('Engine Bay Wash', 'លាងម៉ាស៊ីន', 'wash', ?, 20, ?, ?, 1)")
        ->execute([$washCatId, 'public/uploads/services/wrong_fluid_600.webp', 'public/uploads/services/wrong_fluid_200.webp']);
    $engBayId = (int)$pdo->lastInsertId();
    $priceIns->execute([$engBayId, 'small_car', 4.00, 16400, 20]);

    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, image_path, thumb_path, is_active) VALUES ('Brake Pad Replacement (Labor)', 'ប្តូរស្បែកហ្វ្រាំង', 'repair', ?, 15, ?, ?, 1)")
        ->execute([$repairCatId, 'public/uploads/services/' . $scentImg600, 'public/uploads/services/' . $scentImg200]);
    $brakePadId = (int)$pdo->lastInsertId();
    $priceIns->execute([$brakePadId, 'small_car', 8.00, 32800, 40]);

    // Seed additional technician services & mismatched-category_id spare parts for cleanup linking
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Wiper Blade Change (Labor)', 'ប្តូរផ្លិតទឹក', 'repair', ?, 10, 1)")->execute([$repairCatId]);
    $wiperSvcId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Battery Replacement & Electrical Test', 'ប្តូរអាគុយ', 'repair', ?, 15, 1)")->execute([$repairCatId]);
    $batterySvcId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Headlight / Tail Bulb Change', 'ប្តូរអំពូល', 'repair', ?, 15, 1)")->execute([$repairCatId]);
    $bulbSvcId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO services (name_en, name_km, category, category_id, base_duration_minutes, is_active) VALUES ('Tire Change & Wheel Balance', 'ប្តូរសំបកកង់', 'repair', ?, 30, 1)")->execute([$repairCatId]);
    $tireSvcId = (int)$pdo->lastInsertId();

    $spareCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'product' AND code = 'spare_part' LIMIT 1")->fetchColumn();
    $careCatId = (int)$pdo->query("SELECT id FROM categories WHERE type = 'product' AND code = 'care_product' LIMIT 1")->fetchColumn();

    // Seed products pointing mistakenly to $repairCatId (service category #2) + NULL install_service_id
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('Ceramic Heavy-Duty Brake Pads', 'ស្បែកហ្វ្រាំង', 'spare_part', ?, 32.00, 131200, 5, 1)")->execute([$repairCatId]);
    $prodBrakeId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('Bosch Wiper Blades Pair', 'ផ្លិតទឹក', 'spare_part', ?, 15.00, 61500, 5, 1)")->execute([$repairCatId]);
    $prodWiperId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('GS 12V Car Battery', 'អាគុយ', 'spare_part', ?, 85.00, 348500, 4, 1)")->execute([$repairCatId]);
    $prodBatId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('Osram H4 Halogen Bulb', 'អំពូល', 'spare_part', ?, 9.00, 36900, 10, 1)")->execute([$repairCatId]);
    $prodBulbId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('Michelin Tire Patch Kit', 'ប៉ះកង់', 'spare_part', ?, 12.00, 49200, 8, 1)")->execute([$repairCatId]);
    $prodTireId = (int)$pdo->lastInsertId();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('Air Freshener Can', 'ទឹកអប់', 'care_product', ?, 3.00, 12300, 10, 1)")->execute([$repairCatId]);
    $prodCareId = (int)$pdo->lastInsertId();

    // Seed leftover test category & 'gh' test product and ensure cleanup removes them when unreferenced
    $pdo->prepare("INSERT INTO categories (type, work_area, code, name_en, name_km, is_active) VALUES ('product', 'wash', 'test', 'Test', 'សាកល្បង', 0)")->execute();
    $pdo->prepare("INSERT INTO products (name_en, name_km, category, category_id, price_usd, price_khr, stock_qty, is_active) VALUES ('gh', 'gh', 'engine_oil', 3, 35.00, 143500, 12, 1)")->execute();

    $pdo->prepare("UPDATE categories SET name_en = 'Washing Services', name_km = 'Washing Services' WHERE type = 'service' AND code = 'wash'")->execute();
    $pdo->prepare("UPDATE services SET name_km = 'Oil Change' WHERE LOWER(name_en) LIKE '%oil%change%'")->execute();

    $res1 = runCloudServiceCleanup($pdo, [
        'services_upload_dir' => $tmpUploads,
        'image_backup_dir' => $tmpBackup,
    ]);
    assertTrue((bool)($res1['success'] ?? false), 'runCloudServiceCleanup() succeeds on first run');

    assertSameVal($spareCatId, (int)$pdo->query("SELECT category_id FROM products WHERE id = {$prodBrakeId}")->fetchColumn(), 'Spare part category_id is fixed to spare_part category');
    assertSameVal($careCatId, (int)$pdo->query("SELECT category_id FROM products WHERE id = {$prodCareId}")->fetchColumn(), 'Care product category_id is fixed to care_product category');

    assertSameVal($brakePadId, (int)$pdo->query("SELECT install_service_id FROM products WHERE id = {$prodBrakeId}")->fetchColumn(), 'Brake pad product linked to Brake Pad Replacement');
    assertSameVal($wiperSvcId, (int)$pdo->query("SELECT install_service_id FROM products WHERE id = {$prodWiperId}")->fetchColumn(), 'Wiper blade product linked to Wiper Blade Change');
    assertSameVal($batterySvcId, (int)$pdo->query("SELECT install_service_id FROM products WHERE id = {$prodBatId}")->fetchColumn(), 'Battery product linked to Battery Replacement');
    assertSameVal($bulbSvcId, (int)$pdo->query("SELECT install_service_id FROM products WHERE id = {$prodBulbId}")->fetchColumn(), 'Headlight bulb product linked to Bulb Change');
    assertSameVal($tireSvcId, (int)$pdo->query("SELECT install_service_id FROM products WHERE id = {$prodTireId}")->fetchColumn(), 'Tire patch product linked to Tire Change & Wheel Balance');
    assertSameVal(0, (int)$pdo->query("SELECT COALESCE(install_service_id, 0) FROM products WHERE id = {$prodCareId}")->fetchColumn(), 'Care air freshener keeps install_service_id NULL');

    // UI & InstallServiceManager helpers for Technician Service column & missing link warning
    assertTrue(method_exists('InstallServiceManager', 'productNeedsInstallMapping'), 'InstallServiceManager::productNeedsInstallMapping() exists');
    if (method_exists('InstallServiceManager', 'productNeedsInstallMapping')) {
        assertTrue(InstallServiceManager::productNeedsInstallMapping(['category' => 'spare_part', 'name_en' => 'Brake Pads']), 'Spare part needs install mapping');
        assertTrue(!InstallServiceManager::productNeedsInstallMapping(['category' => 'care_product', 'name_en' => 'Air Freshener Can']), 'Air freshener care_product does not need install mapping');
    }
    $categoriesViewSrc = (string)file_get_contents($rootDir . '/views/owner/categories.php');
    assertTrue(str_contains($categoriesViewSrc, 'Technician Service'), 'Product Categories table has a Technician Service column');
    $oilCareViewSrc = (string)file_get_contents($rootDir . '/views/owner/oil_care.php');
    assertTrue(str_contains($oilCareViewSrc, 'prod_install_service_id') && str_contains($oilCareViewSrc, 'No technician service link'), 'Products view has Technician Service edit field and missing-link warning');

    // Products list Delete visibility, Edit auth check, Manage Stock category filters, Category dropdown availability & test data cleanup
    assertTrue(str_contains($oilCareViewSrc, 'isProductCatalogView && Auth::can(\'oil_care.delete\')'), 'Product List exposes standalone Delete Product button for authorized users');
    assertTrue(preg_match('/if\s*\(Auth::can\(\'oil_care\.edit\'\)\).*?openEditProductModal/s', $oilCareViewSrc) === 1, 'Edit Product button is gated by Auth::can(\'oil_care.edit\')');
    assertTrue(preg_match('/pw-toolbar-right[\s\S]*?if\s*\(!\$isLowStockView\)\s*:[\s\S]*?pwCategoryFilter/', $oilCareViewSrc) === 1, 'Category & Brand filters are also available on Manage Stock');
    assertTrue(!str_contains($categoriesViewSrc, 'option.hidden = !matched'), 'Add/Edit Product Category dropdown does not hide technician services before/after typing');
    assertTrue(str_contains($categoriesViewSrc, 'ប្រេងម៉ាស៊ីន'), 'Add Product Category modal uses a product Khmer placeholder');
    assertSameVal(0, (int)$pdo->query("SELECT COUNT(*) FROM categories WHERE type = 'product' AND code = 'test'")->fetchColumn(), 'Unused Test product category is deleted');
    assertSameVal(0, (int)$pdo->query("SELECT COUNT(*) FROM products WHERE LOWER(name_en) = 'gh'")->fetchColumn(), 'Unused test product gh is deleted');

    // Services & Categories cleanup checks
    assertTrue(!str_contains($categoriesViewSrc, '!InstallServiceManager::serviceMatchesProductCategory($categoryRow, $linkedService)'), 'categories.php warning check does not use stale serviceMatchesProductCategory restriction');
    assertTrue(preg_match('/elseif\s*\(\$action\s*===\s*\'toggle_status\'\)\s*\{[\s\S]*?in_array\(\$catRow\[\'code\'\],\s*\[\'wash\',\s*\'repair\'/', $categoriesViewSrc) === 1, 'categories.php toggle_status protects core system categories from accidental deactivation');
    $servicesViewSrc = (string)file_get_contents($rootDir . '/views/owner/services.php');
    assertTrue(!str_contains($servicesViewSrc, '>Base Time</th>'), 'services.php removes redundant Base Time column from table header');
    assertTrue(str_contains($servicesViewSrc, 'type="hidden" name="base_duration_minutes"') && str_contains($servicesViewSrc, 'min="0"'), 'services.php hides Base Time input and enforces min="0" on prices');
    assertTrue(preg_match('/max\(0\.00,\s*\(float\)/', $servicesViewSrc) === 1 && preg_match('/max\(1,\s*\(int\)/', $servicesViewSrc) === 1, 'services.php clamps prices and minutes server-side');
    assertSameVal('សេវាលាងរថយន្ត', (string)$pdo->query("SELECT name_km FROM categories WHERE type = 'service' AND code = 'wash' LIMIT 1")->fetchColumn(), 'Washing Services has Khmer name_km after cleanup');
    assertSameVal('ប្តូរប្រេងម៉ាស៊ីន', (string)$pdo->query("SELECT name_km FROM services WHERE LOWER(name_en) LIKE '%oil%change%' LIMIT 1")->fetchColumn(), 'Oil Change service has Khmer name_km after cleanup');

    $hellCount = (int)$pdo->query("SELECT COUNT(*) FROM categories WHERE type = 'service' AND code = 'hell'")->fetchColumn();
    $partsCount = (int)$pdo->query("SELECT COUNT(*) FROM categories WHERE type = 'service' AND code = 'parts'")->fetchColumn();
    assertSameVal(0, $hellCount, 'Unused Hell service category is deleted');
    assertSameVal(0, $partsCount, 'Unused Oils & Parts service category is deleted');

    $fullBase = (int)$pdo->query("SELECT base_duration_minutes FROM services WHERE id = {$fullWashId}")->fetchColumn();
    assertSameVal(40, $fullBase, 'Full Wash base_duration_minutes matches small_car time (40m)');

    $engRow = $pdo->query("SELECT image_path, thumb_path FROM services WHERE id = {$engBayId}")->fetch(PDO::FETCH_ASSOC);
    assertSameVal('public/uploads/services/' . $engineImg600, $engRow['image_path'] ?? null, 'Engine Bay Wash receives Engine Bay photo');

    $brakeRow = $pdo->query("SELECT image_path, thumb_path FROM services WHERE id = {$brakePadId}")->fetch(PDO::FETCH_ASSOC);
    assertSameVal('public/uploads/services/' . $brakeImg600, $brakeRow['image_path'] ?? null, 'Brake Pad Replacement receives Brake Rotor photo');

    $extRow = $pdo->query("SELECT image_path, thumb_path FROM services WHERE id = {$extWashId}")->fetch(PDO::FETCH_ASSOC);
    assertSameVal(null, $extRow['image_path'] ?? null, 'Exterior Wash cleared to icon (NULL image_path)');

    assertTrue(file_exists($tmpUploads . DIRECTORY_SEPARATOR . $engineImg600), 'Engine Bay photo remains in active uploads');
    assertTrue(file_exists($tmpUploads . DIRECTORY_SEPARATOR . $brakeImg600), 'Brake Rotor photo remains in active uploads');
    assertTrue(!file_exists($tmpUploads . DIRECTORY_SEPARATOR . $scentImg600) && file_exists($tmpBackup . DIRECTORY_SEPARATOR . $scentImg600), 'Unused scent image is moved to backup dir');

    // Engine Oils and Oil Filters categories linked to Oil Change
    $oilSvcId = (int)$pdo->query("SELECT id FROM services WHERE LOWER(name_en) LIKE '%oil%change%' AND is_active = 1 ORDER BY id ASC LIMIT 1")->fetchColumn();
    $engOilLink = (int)$pdo->query("SELECT install_service_id FROM categories WHERE type = 'product' AND code = 'engine_oil' LIMIT 1")->fetchColumn();
    $oilFiltLink = (int)$pdo->query("SELECT install_service_id FROM categories WHERE type = 'product' AND code = 'oil_filter' LIMIT 1")->fetchColumn();
    assertSameVal($oilSvcId, $engOilLink, 'Engine Oils product category is linked to Oil Change service');
    assertSameVal($oilSvcId, $oilFiltLink, 'Oil Filters product category is linked to Oil Change service');

    // Second run must be idempotent
    $res2 = runCloudServiceCleanup($pdo, [
        'services_upload_dir' => $tmpUploads,
        'image_backup_dir' => $tmpBackup,
    ]);
    assertTrue((bool)($res2['success'] ?? false), 'runCloudServiceCleanup() is idempotent on second run');

    // Cleanup temp dirs
    foreach (glob($tmpUploads . DIRECTORY_SEPARATOR . '*') ?: [] as $f) @unlink($f);
    foreach (glob($tmpBackup . DIRECTORY_SEPARATOR . '*') ?: [] as $f) @unlink($f);
    @rmdir($tmpUploads);
    @rmdir($tmpBackup);
}

if ($tmpSqlitePath && file_exists($tmpSqlitePath)) {
    @unlink($tmpSqlitePath);
}

echo "\nSummary: {$passed} passed, {$failed} failed.\n";
exit($failed > 0 ? 1 : 0);
