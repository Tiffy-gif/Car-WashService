<?php
declare(strict_types=1);

require_once __DIR__ . '/Database.php';
require_once __DIR__ . '/AuditLogger.php';
require_once __DIR__ . '/Helpers.php';
require_once __DIR__ . '/StockControl.php';
require_once __DIR__ . '/BayManager.php';
require_once __DIR__ . '/OrderGate.php';
require_once __DIR__ . '/InstallServiceManager.php';

class TechnicalManager {

    /**
     * Ensure a Job Order and its 2-lane tasks exist for the given order.
     */
    public static function ensureJobOrder(PDO $pdo, int $orderId, ?int $techId = null, ?string $techName = null): array {
        $oStmt = $pdo->prepare("SELECT * FROM orders WHERE id = ?");
        $oStmt->execute([$orderId]);
        $order = $oStmt->fetch(PDO::FETCH_ASSOC);

        if (!$order) {
            throw new Exception("Order ID {$orderId} not found.");
        }

        // Generate job order UID if not set
        $jobUid = $order['job_order_uid'] ?? null;
        if (empty($jobUid)) {
            $jobUid = generate_unique_id('JOB');
            try {
                $pdo->prepare("UPDATE orders SET job_order_uid = ? WHERE id = ?")->execute([$jobUid, $orderId]);
            } catch (Throwable $e) {
                // Ignore if job_order_uid column is absent in isolated SQLite test environments
            }
        }

        // Assign mechanic if provided
        if ($techId) {
            $chkOm = $pdo->prepare("SELECT COUNT(*) FROM order_mechanics WHERE order_id = ? AND mechanic_id = ?");
            $chkOm->execute([$orderId, $techId]);
            if (((int)$chkOm->fetchColumn()) === 0) {
                $pdo->prepare("INSERT INTO order_mechanics (order_id, mechanic_id, commission_usd) VALUES (?, ?, 0.00)")
                    ->execute([$orderId, $techId]);
            }
        }

        // Check existing tasks for this order
        $tasksStmt = $pdo->prepare("SELECT * FROM order_tasks WHERE order_id = ? ORDER BY sequence ASC, id ASC");
        $tasksStmt->execute([$orderId]);
        $existingTasks = $tasksStmt->fetchAll(PDO::FETCH_ASSOC);

        // Fetch order items to determine services
        $itemsStmt = $pdo->prepare("
            SELECT oi.*, s.category AS service_category, c.work_area AS category_work_area
            FROM order_items oi
            LEFT JOIN services s ON s.id = oi.service_id
            LEFT JOIN categories c ON (s.category_id = c.id OR (s.category_id IS NULL AND c.type = 'service' AND c.code = s.category))
            WHERE oi.order_id = ? AND oi.item_type IN ('service', 'repair')
            ORDER BY oi.id ASC
        ");
        $itemsStmt->execute([$orderId]);
        $orderItems = $itemsStmt->fetchAll(PDO::FETCH_ASSOC);

        $technicalServices = [];
        $seenTechnicalServices = [];
        $hasOrderedInspection = false;
        foreach ($orderItems as $it) {
            $name = trim((string)($it['service_name'] ?? ''));
            $nameLower = strtolower($name);
            $category = strtolower((string)($it['service_category'] ?? ''));
            $isInspection = str_contains($nameLower, 'inspection') || str_contains($nameLower, 'safety check');
            if ($isInspection || in_array($category, ['inspection', 'safety_inspection'], true)) {
                $hasOrderedInspection = true;
                continue;
            }
            $workArea = InstallServiceManager::classifyServiceWorkArea([
                'category' => $category,
                'work_area' => $it['category_work_area'] ?? '',
                'name_en' => $name,
            ]);
            if ($workArea !== 'technician') continue;

            $taskType = InstallServiceManager::resolveTechnicianTaskType(['name_en' => $name]);
            $service = ['type' => $taskType, 'title' => $name ?: 'Technical Service'];
            $serviceKey = $service['type'] . ':' . mb_strtolower(trim($service['title']));
            if (isset($seenTechnicalServices[$serviceKey])) continue;
            $seenTechnicalServices[$serviceKey] = true;
            $technicalServices[] = $service;
        }

        // Ensure exactly one task per ordered technical service. Reuse a matching
        // legacy waiting task where possible; never invent an un-ordered oil job.
        $insertTask = $pdo->prepare("INSERT INTO order_tasks (order_id, task_type, title, sequence, lane, status, bay_id, assigned_user_id, parts_status, created_at, updated_at) VALUES (?, ?, ?, ?, 'lane_1', 'waiting', ?, ?, 'none', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)");
        $nextSequence = 0;
        foreach ($existingTasks as $existingTask) {
            if (in_array($existingTask['task_type'], ['oil_change', 'repair'], true)) {
                $nextSequence = max($nextSequence, (int)$existingTask['sequence']);
            }
        }
        $usedTaskIds = [];
        foreach ($technicalServices as $service) {
            $matchingTask = null;
            foreach ($existingTasks as $existingTask) {
                if (isset($usedTaskIds[(int)$existingTask['id']])) continue;
                if ($existingTask['task_type'] === $service['type'] && mb_strtolower(trim((string)$existingTask['title'])) === mb_strtolower(trim($service['title']))) {
                    $matchingTask = $existingTask;
                    break;
                }
            }
            if ($matchingTask) {
                $usedTaskIds[(int)$matchingTask['id']] = true;
                continue;
            }
            $legacyTask = null;
            foreach ($existingTasks as $existingTask) {
                if (!isset($usedTaskIds[(int)$existingTask['id']]) && $existingTask['task_type'] === $service['type'] && $existingTask['status'] === 'waiting') {
                    $legacyTask = $existingTask;
                    break;
                }
            }
            if ($legacyTask) {
                $pdo->prepare("UPDATE order_tasks SET title = ?, assigned_user_id = COALESCE(?, assigned_user_id), updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                    ->execute([$service['title'], $techId, (int)$legacyTask['id']]);
                $usedTaskIds[(int)$legacyTask['id']] = true;
                continue;
            }
            $nextSequence++;
            $insertTask->execute([$orderId, $service['type'], $service['title'], $nextSequence, $order['bay_id'] ?? 4, $techId]);
        }

        foreach ($existingTasks as $existingTask) {
            $taskId = (int)$existingTask['id'];
            if (in_array($existingTask['task_type'], ['oil_change', 'repair'], true)
                && !isset($usedTaskIds[$taskId])
                && !in_array($existingTask['status'], ['completed', 'cancelled'], true)) {
                $pdo->prepare("UPDATE order_tasks SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                    ->execute([$taskId]);
            }
        }

        // Inspection follows ordered technician services and is not created for wash-only orders.
        $inspectionStmt = $pdo->prepare("SELECT * FROM order_tasks WHERE order_id = ? AND task_type = 'inspection' ORDER BY sequence, id LIMIT 1");
        $inspectionStmt->execute([$orderId]);
        $inspectionTask = $inspectionStmt->fetch(PDO::FETCH_ASSOC);
        $requiresInspection = !empty($technicalServices) || $hasOrderedInspection;
        if ($requiresInspection && !$inspectionTask) {
            $maxSequence = (int)$pdo->query("SELECT COALESCE(MAX(sequence), 0) FROM order_tasks WHERE order_id = {$orderId} AND task_type IN ('oil_change', 'repair') AND status != 'cancelled'")->fetchColumn();
            $pdo->prepare("
                INSERT INTO order_tasks (
                    order_id, task_type, title, sequence, lane, status, bay_id,
                    assigned_user_id, parts_status, created_at, updated_at
                ) VALUES (?, 'inspection', 'Guided Multi-Point Safety Inspection', ?, 'lane_2', 'waiting', ?, ?, 'none', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
            ")->execute([$orderId, $maxSequence + 1, $order['bay_id'] ?? 4, $techId]);
        } elseif ($requiresInspection && $inspectionTask && !in_array($inspectionTask['status'], ['completed', 'cancelled'], true)) {
            $maxSequence = (int)$pdo->query("SELECT COALESCE(MAX(sequence), 0) FROM order_tasks WHERE order_id = {$orderId} AND task_type IN ('oil_change', 'repair') AND status != 'cancelled'")->fetchColumn();
            $pdo->prepare("UPDATE order_tasks SET sequence = ?, lane = 'lane_2', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
                ->execute([$maxSequence + 1, (int)$inspectionTask['id']]);
        } elseif (!$requiresInspection && $inspectionTask && !in_array($inspectionTask['status'], ['completed', 'cancelled'], true)) {
            $pdo->prepare("UPDATE order_tasks SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND task_type = 'inspection' AND status NOT IN ('completed', 'cancelled')")
                ->execute([$orderId]);
        }

        // Only orders with an ordered technical service require an inspection.
        if ($requiresInspection) {
            self::ensureDefaultChecklist($pdo, $orderId);
            // Keep the task board in sync with already-recorded checklist results
            // (including a page reload after the last checklist save).
            self::completeInspectionTaskFromChecklist($pdo, $orderId, $techId, $techName);
        }

        if (empty($existingTasks) && ($requiresInspection || !empty($technicalServices))) {
            AuditLogger::log('JOB_ORDER_CREATED', "Job Order {$jobUid} initialized with 2 simultaneous lanes (Oil/Mechanical & Guided Inspection) for vehicle {$order['plate_number']}", 'order', (string)$orderId, $techId, $techName ?? 'Technician');
        }

        return [
            'success' => true,
            'job_order_uid' => $jobUid,
            'order_id' => $orderId
        ];
    }

    /**
     * Ensure standard guided inspection items exist for an order.
     */
    public static function ensureDefaultChecklist(PDO $pdo, int $orderId): void {
        $vehicleStmt = $pdo->prepare("SELECT vehicle_type FROM orders WHERE id = ?");
        $vehicleStmt->execute([$orderId]);
        $vehicleType = strtolower((string)$vehicleStmt->fetchColumn());
        $isMotorbike = in_array($vehicleType, ['motorbike', 'motorcycle', 'bike'], true);
        $defaultItems = $isMotorbike ? [
            ['key' => 'bike_front_brake', 'name' => 'Front Brake Condition', 'notes' => 'Inspect brake operation and visible wear.'],
            ['key' => 'bike_rear_brake', 'name' => 'Rear Brake Condition', 'notes' => 'Inspect rear brake operation and visible wear.'],
            ['key' => 'bike_front_tire_depth', 'name' => 'Front Tire Tread Depth (mm)', 'notes' => 'Record measured tread depth in millimeters.'],
            ['key' => 'bike_rear_tire_depth', 'name' => 'Rear Tire Tread Depth (mm)', 'notes' => 'Record measured tread depth in millimeters.'],
            ['key' => 'bike_battery_voltage', 'name' => 'Battery Voltage (V)', 'notes' => 'Record measured battery voltage.'],
            ['key' => 'bike_chain_condition', 'name' => 'Chain & Drive Condition', 'notes' => 'Check chain tension, lubrication, and visible wear.'],
            ['key' => 'bike_oil_leak', 'name' => 'Engine Oil Leak Check', 'notes' => 'Inspect the engine and drain area for leaks.'],
        ] : [
            ['key' => 'car_brake_pad_thickness', 'name' => 'Brake Pad Thickness (mm)', 'notes' => 'Record measured brake pad thickness in millimeters.'],
            ['key' => 'car_tire_tread_depth', 'name' => 'Tire Tread Depth (mm)', 'notes' => 'Record measured tread depth in millimeters.'],
            ['key' => 'car_battery_voltage', 'name' => 'Battery Voltage (V)', 'notes' => 'Record measured battery voltage.'],
            ['key' => 'car_fluid_leaks', 'name' => 'Fluid Leak Check', 'notes' => 'Inspect engine bay and underbody for visible leaks.'],
            ['key' => 'car_lights', 'name' => 'Lights & Indicators', 'notes' => 'Check exterior lights and turn indicators.'],
            ['key' => 'car_wipers', 'name' => 'Wipers & Windshield', 'notes' => 'Check wipers and windshield condition.'],
        ];

        // Migrate generic legacy keys to this vehicle's correct checklist.
        $legacyMap = $isMotorbike ? [
            'brake_pad_thickness' => 'bike_front_brake',
            'tire_tread_depth' => 'bike_front_tire_depth',
            'battery_health' => 'bike_battery_voltage',
            'underbody_leaks' => 'bike_oil_leak',
        ] : [
            'brake_pad_thickness' => 'car_brake_pad_thickness',
            'tire_tread_depth' => 'car_tire_tread_depth',
            'battery_health' => 'car_battery_voltage',
            'underbody_leaks' => 'car_fluid_leaks',
        ];
        foreach ($legacyMap as $oldKey => $newKey) {
            $exists = $pdo->prepare("SELECT id FROM inspection_checklists WHERE order_id = ? AND item_key = ? LIMIT 1");
            $exists->execute([$orderId, $newKey]);
            if (!$exists->fetchColumn()) {
                $pdo->prepare("UPDATE inspection_checklists SET item_key = ? WHERE order_id = ? AND item_key = ?")
                    ->execute([$newKey, $orderId, $oldKey]);
            } else {
                $pdo->prepare("DELETE FROM inspection_checklists WHERE order_id = ? AND item_key = ?")
                    ->execute([$orderId, $oldKey]);
            }
        }
        // Remove duplicate rows by key, preserving the earliest recorded result.
        $existingStmt = $pdo->prepare("SELECT id, item_key FROM inspection_checklists WHERE order_id = ? ORDER BY id ASC");
        $existingStmt->execute([$orderId]);
        $existingKeys = [];
        foreach ($existingStmt->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $key = strtolower(trim((string)$row['item_key']));
            if (isset($existingKeys[$key])) {
                $pdo->prepare("DELETE FROM inspection_checklists WHERE id = ?")->execute([(int)$row['id']]);
            } else {
                $existingKeys[$key] = true;
            }
        }

        $ins = $pdo->prepare("
            INSERT INTO inspection_checklists (
                order_id, item_key, item_name, status, is_mandatory, notes, created_at, updated_at
            ) VALUES (?, ?, ?, 'pending', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ");

        foreach ($defaultItems as $item) {
            if (!isset($existingKeys[$item['key']])) {
                $ins->execute([$orderId, $item['key'], $item['name'], 1, $item['notes']]);
            }
        }
    }

    /** Mark inspection complete once every required checklist result is recorded. */
    private static function completeInspectionTaskFromChecklist(PDO $pdo, int $orderId, ?int $userId, ?string $userName): bool {
        $check = self::validateInspectionChecklist($pdo, $orderId);
        if (empty($check['passed']) || (int)($check['count'] ?? 0) === 0) {
            return false;
        }

        // For a legacy checklist already completed before this sync was added,
        // attribute completion to the technician who recorded its latest result.
        $actorStmt = $pdo->prepare("SELECT checked_by_id, checked_by_name FROM inspection_checklists WHERE order_id = ? AND is_mandatory = 1 AND status != 'pending' ORDER BY checked_at DESC, id DESC LIMIT 1");
        $actorStmt->execute([$orderId]);
        $actor = $actorStmt->fetch(PDO::FETCH_ASSOC) ?: [];
        if (!empty($actor['checked_by_id'])) $userId = (int)$actor['checked_by_id'];
        if (!empty($actor['checked_by_name'])) $userName = (string)$actor['checked_by_name'];

        $stmt = $pdo->prepare("UPDATE order_tasks
            SET status = 'completed', completed_at = COALESCE(completed_at, CURRENT_TIMESTAMP),
                completed_by_user_id = COALESCE(completed_by_user_id, ?), updated_at = CURRENT_TIMESTAMP
            WHERE order_id = ? AND task_type = 'inspection' AND status NOT IN ('completed', 'cancelled')");
        $stmt->execute([$userId, $orderId]);
        if ($stmt->rowCount() > 0) {
            AuditLogger::log('TASK_FINISHED', "Inspection task completed from recorded checklist results on Order #{$orderId}", 'order', (string)$orderId, $userId, $userName ?: 'Technician');
            return true;
        }
        return false;
    }

    /**
     * Start a specific task.
     */
    public static function startTask(
        PDO $pdo,
        int $taskId,
        int $userId,
        string $userName,
        ?string $managerPin = null,
        ?string $overrideReason = null,
        ?string $managerUsername = null
    ): array {
        $tStmt = $pdo->prepare("SELECT * FROM order_tasks WHERE id = ?");
        $tStmt->execute([$taskId]);
        $task = $tStmt->fetch(PDO::FETCH_ASSOC);

        if (!$task) {
            throw new Exception("Task ID {$taskId} not found.");
        }

        $taskStatus = strtolower((string)($task['status'] ?? ''));
        if (in_array($taskStatus, ['completed', 'cancelled'], true)) {
            throw new Exception("Task '{$task['title']}' is {$taskStatus} and cannot be started.");
        }
        if ($taskStatus === 'in_progress') {
            return ['success' => true, 'message' => "Task '{$task['title']}' is already in progress."];
        }
        if (!in_array($taskStatus, ['waiting', 'ready_for_tech'], true)) {
            throw new Exception("Task '{$task['title']}' cannot be started from status '{$taskStatus}'.");
        }

        $orderId = (int)$task['order_id'];

        $priorTaskStmt = $pdo->prepare("SELECT title FROM order_tasks WHERE order_id = ? AND sequence < ? AND task_type IN ('oil_change', 'repair', 'inspection') AND status NOT IN ('completed', 'cancelled') ORDER BY sequence, id LIMIT 1");
        $priorTaskStmt->execute([$orderId, (int)$task['sequence']]);
        $priorTask = $priorTaskStmt->fetchColumn();
        if ($priorTask) {
            throw new Exception("Complete '{$priorTask}' before starting '{$task['title']}'.");
        }

        // Enforce "No receipt, no wash/work"
        OrderGate::assertReceiptPrinted($pdo, $orderId, $managerPin, $overrideReason, $managerUsername, $userId, $userName, 'mechanic');

        $startStmt = $pdo->prepare("
            UPDATE order_tasks 
            SET status = 'in_progress', started_at = COALESCE(started_at, CURRENT_TIMESTAMP), assigned_user_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND status IN ('waiting', 'ready_for_tech')
        ");
        $startStmt->execute([$userId, $taskId]);
        if ($startStmt->rowCount() !== 1) {
            throw new Exception("Task '{$task['title']}' changed state. Refresh the workstation and try again.");
        }

        // Keep order repair_status in 'working'
        $pdo->prepare("UPDATE orders SET repair_status = 'working', started_at = COALESCE(started_at, CURRENT_TIMESTAMP) WHERE id = ?")
            ->execute([$orderId]);

        AuditLogger::log('TASK_STARTED', "Technician started task '{$task['title']}' (Lane: {$task['lane']}) on Order #{$orderId}", 'order_task', (string)$taskId, $userId, $userName);

        return ['success' => true, 'message' => "Task '{$task['title']}' is now in progress."];
    }

    /**
     * Update an inspection checklist item.
     */
    public static function updateChecklistItem(
        PDO $pdo,
        int $itemId,
        string $status,
        ?string $measurement = null,
        ?string $notes = null,
        ?int $userId = null,
        ?string $userName = null
    ): array {
        $validStatuses = ['pass', 'caution', 'fail', 'pending'];
        if (!in_array($status, $validStatuses, true)) {
            throw new Exception("Invalid inspection status: {$status}");
        }

        $stmt = $pdo->prepare("SELECT * FROM inspection_checklists WHERE id = ?");
        $stmt->execute([$itemId]);
        $item = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$item) {
            throw new Exception("Checklist item ID {$itemId} not found.");
        }

        // Never create measurements that the technician did not provide.
        $requiresMeasurement = self::inspectionMeasurementRule($item);
        $finalMeasurement = $status === 'pass'
            ? null
            : (($measurement !== null && trim($measurement) !== '') ? trim($measurement) : null);
        $finalNotes = trim((string)($notes ?? ''));
        if (in_array($status, ['caution', 'fail'], true) && $finalNotes === '') {
            throw new Exception('Add a short note before saving a Warn or Fail result.');
        }
        if (in_array($status, ['caution', 'fail'], true) && mb_strlen($finalNotes) > 255) {
            throw new Exception('Inspection note must be 255 characters or fewer.');
        }
        if ($finalMeasurement !== null && trim($finalMeasurement) !== '' && !is_numeric($finalMeasurement)) {
            throw new Exception('Measurement must be a number.');
        }
        if ($requiresMeasurement && in_array($status, ['caution', 'fail'], true)) {
            if ($finalMeasurement === null || !is_numeric($finalMeasurement)) {
                throw new Exception('Enter a measured number before saving this Warn or Fail result.');
            }
            $numericMeasurement = (float)$finalMeasurement;
            if ($numericMeasurement < $requiresMeasurement['min'] || $numericMeasurement > $requiresMeasurement['max']) {
                throw new Exception("Measurement for '{$item['item_name']}' must be between {$requiresMeasurement['min']} and {$requiresMeasurement['max']} {$requiresMeasurement['unit']}.");
            }
        }

        $pdo->prepare("
            UPDATE inspection_checklists
            SET status = ?, measurement_value = ?, notes = ?, checked_by_id = ?, checked_by_name = ?, checked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        ")->execute([$status, $finalMeasurement, $finalNotes, $userId, $userName, $itemId]);

        $orderId = (int)$item['order_id'];
        $unpassedCount = (int)$pdo->query("SELECT COUNT(*) FROM inspection_checklists WHERE order_id = {$orderId} AND is_mandatory = 1 AND status != 'pass'")->fetchColumn();

        // The inspection task is the checklist work itself. Once every mandatory
        // item has a valid result, finish that task using the signed-in inspector;
        // the separate Finish Job action still cannot complete repair/oil tasks.
        $inspectionTaskCompleted = self::completeInspectionTaskFromChecklist($pdo, $orderId, $userId, $userName);

        AuditLogger::log('INSPECTION_ITEM_UPDATED', "Inspection item '{$item['item_name']}' set to {$status}" . ($finalMeasurement !== null ? " (Measurement: {$finalMeasurement})" : '') . " by {$userName}", 'inspection', (string)$itemId, $userId, $userName);

        return [
            'success' => true,
            'item_id' => $itemId,
            'status' => $status,
            'all_passed' => ($unpassedCount === 0),
            'inspection_task_completed' => $inspectionTaskCompleted,
            'message' => "Checklist item '{$item['item_name']}' updated to {$status}."
        ];
    }

    /** Return the allowed measured range for inspection fields that need numbers. */
    public static function inspectionMeasurementRule(array $item): ?array {
        $key = strtolower(trim((string)($item['item_key'] ?? '')));
        $name = strtolower(trim((string)($item['item_name'] ?? '')));
        if (str_contains($key, 'brake_pad') || str_contains($name, 'brake pad thickness')) {
            return ['min' => 0, 'max' => 20, 'unit' => 'mm'];
        }
        if (str_contains($key, 'tire_depth') || str_contains($key, 'tread_depth') || str_contains($name, 'tire tread') || str_contains($name, 'tyre tread')) {
            return ['min' => 0, 'max' => 15, 'unit' => 'mm'];
        }
        if (str_contains($key, 'battery_voltage') || str_contains($name, 'voltage') || str_contains($name, 'battery volts')) {
            return ['min' => 0, 'max' => 16, 'unit' => 'V'];
        }
        return null;
    }

    /**
     * Bulk passing is disabled: checklist results must come from actual checks.
     */
    public static function passAllChecklistItems(
        PDO $pdo,
        int $orderId,
        ?int $userId = null,
        ?string $userName = null
    ): array {
        throw new Exception('Bulk inspection approval is disabled. Record each checklist result using the actual inspection findings.');
    }

    /**
     * Validate that all mandatory checklist items have a recorded result.
     * Throws Exception or returns array.
     */
    public static function validateInspectionChecklist(PDO $pdo, int $orderId): array {
        $stmt = $pdo->prepare("SELECT * FROM inspection_checklists WHERE order_id = ? AND is_mandatory = 1");
        $stmt->execute([$orderId]);
        $items = $stmt->fetchAll(PDO::FETCH_ASSOC);

        if (empty($items)) {
            return ['passed' => true, 'count' => 0];
        }

        foreach ($items as $it) {
            if ($it['status'] === 'pending') {
                return [
                    'passed' => false,
                    'error' => 'MANDATORY_INSPECTION_INCOMPLETE',
                    'blocking_item' => $it,
                    'message' => "Cannot finish job: record a result for '{$it['item_name']}'."
                ];
            }
            if (in_array($it['status'], ['caution', 'fail'], true) && trim((string)($it['notes'] ?? '')) === '') {
                return [
                    'passed' => false,
                    'error' => 'INSPECTION_NOTE_REQUIRED',
                    'blocking_item' => $it,
                    'message' => "Cannot finish job: add a note for '{$it['item_name']}' marked " . strtoupper($it['status']) . "."
                ];
            }
        }

        return ['passed' => true, 'count' => count($items)];
    }

    /**
     * Adjust oil quantity if actual amount used differs from reserved amount.
     * Automatically adjusts stock deduction and updates order item.
     */
    public static function adjustOilUsage(PDO $pdo, int $orderId, float $actualOilUsed, int $oilProductId, int $userId, string $userName): array {
        if ($actualOilUsed <= 0) {
            throw new Exception("Actual oil used must be greater than zero.");
        }

        $oStmt = $pdo->prepare("SELECT * FROM orders WHERE id = ?");
        $oStmt->execute([$orderId]);
        $order = $oStmt->fetch(PDO::FETCH_ASSOC);

        if (!$order) {
            throw new Exception("Order ID {$orderId} not found.");
        }

        if ($oilProductId <= 0) {
            throw new Exception('Select the engine oil product used for this service.');
        }
        $pStmt = $pdo->prepare("SELECT id, name_en, category, unit, stock_qty FROM products WHERE id = ? AND is_active = 1 FOR UPDATE");
        $pStmt->execute([$oilProductId]);
        $prod = $pStmt->fetch(PDO::FETCH_ASSOC);
        if (!$prod || strtolower((string)$prod['category']) !== 'engine_oil') {
            throw new Exception('Select an active engine oil product.');
        }
        $packageText = strtolower((string)$prod['unit'] . ' ' . (string)$prod['name_en']);
        $packageLiters = 0.0;
        if (preg_match('/(\d+(?:\.\d+)?)\s*(?:l|liter|litre)s?\b/i', $packageText, $matches)) {
            $packageLiters = (float)$matches[1];
        } elseif (preg_match('/^(?:l|liter|litre)s?$/i', trim((string)$prod['unit']))) {
            $packageLiters = 1.0;
        }
        if ($packageLiters <= 0) {
            throw new Exception('This product has no usable package size. Set its unit to a size such as can (4L) or liter.');
        }
        // A product sale already removes the purchased package from stock at
        // order creation. Count that sold oil as the first source of workshop
        // usage so completing the linked oil-change service does not deduct it
        // a second time. Only usage above the sold volume consumes extra stock.
        $soldOilStmt = $pdo->prepare("SELECT COALESCE(SUM(qty), 0) FROM order_items WHERE order_id = ? AND product_id = ? AND item_type IN ('product', 'spare_part')");
        $soldOilStmt->execute([$orderId, $oilProductId]);
        $soldPackages = max(0, (int)$soldOilStmt->fetchColumn());
        $soldOilLiters = $soldPackages * $packageLiters;
        $additionalOilLiters = max(0.0, $actualOilUsed - $soldOilLiters);
        $packagesUsed = $additionalOilLiters > 0 ? (int)ceil($additionalOilLiters / $packageLiters) : 0;
        $prevStock = (int)$prod['stock_qty'];
        if ($prevStock < $packagesUsed) {
            throw new Exception("Insufficient stock: {$prod['name_en']} needs {$packagesUsed} package(s), but only {$prevStock} remain.");
        }
        $newStock = $prevStock - $packagesUsed;

        // Update actual_oil_used on orders and order_tasks
        $pdo->prepare("UPDATE orders SET actual_oil_used = ? WHERE id = ?")->execute([$actualOilUsed, $orderId]);
        $pdo->prepare("UPDATE order_tasks SET actual_oil_used = ? WHERE order_id = ? AND task_type = 'oil_change'")
            ->execute([$actualOilUsed, $orderId]);

        // Record shop supply usage without changing the customer's bill.
        if ($packagesUsed > 0) {
            $pdo->prepare("UPDATE products SET stock_qty = ? WHERE id = ?")->execute([$newStock, $oilProductId]);
            StockControl::addLedgerEntry($oilProductId, $prod['name_en'], 'used', (float)$packagesUsed, (float)$prevStock, (float)$newStock, $order['order_number'], "Engine oil usage {$actualOilUsed}L; {$soldPackages} package(s) were already sold on this order, so {$packagesUsed} additional package(s) of {$packageLiters}L were deducted.", $userId);
        }
        AuditLogger::log('OIL_ADJUSTED', "Technician {$userName} recorded {$actualOilUsed}L from {$prod['name_en']} on Order #{$orderId}; {$soldPackages} package(s) sold on this order covered {$soldOilLiters}L and {$packagesUsed} additional package(s) were deducted.", 'order', (string)$orderId, $userId, $userName);

        return [
            'success' => true,
            'order_id' => $orderId,
            'actual_oil_used' => $actualOilUsed,
            'product_id' => $oilProductId,
            'packages_deducted' => $packagesUsed,
            'sold_packages_credited' => $soldPackages,
            'additional_oil_liters' => $additionalOilLiters,
            'message' => $packagesUsed > 0
                ? "Recorded {$actualOilUsed}L used; {$soldPackages} sold package(s) were credited and {$packagesUsed} additional package(s) of {$prod['name_en']} were deducted."
                : "Recorded {$actualOilUsed}L used; the oil sold on this order covered the usage, so stock was not deducted again."
        ];
    }

    /**
     * Finish a single task (Lane 1 or Lane 2).
     */
    public static function finishTask(
        PDO $pdo,
        int $taskId,
        int $userId,
        string $userName,
        ?float $actualOilUsed = null,
        ?int $oilProductId = null
    ): array {
        $tStmt = $pdo->prepare("SELECT * FROM order_tasks WHERE id = ?");
        $tStmt->execute([$taskId]);
        $task = $tStmt->fetch(PDO::FETCH_ASSOC);

        if (!$task) {
            throw new Exception("Task ID {$taskId} not found.");
        }
        if ($task['status'] === 'completed') {
            throw new Exception("Task '{$task['title']}' is already completed.");
        }
        if ($task['status'] === 'cancelled') {
            throw new Exception("Task '{$task['title']}' was cancelled and cannot be completed.");
        }
        if ($task['status'] !== 'in_progress') {
            throw new Exception("Start task '{$task['title']}' before completing it.");
        }

        $orderId = (int)$task['order_id'];

        if ($task['task_type'] === 'oil_change' && ($actualOilUsed === null || $actualOilUsed <= 0)) {
            throw new Exception('Enter the actual oil volume used before finishing this task.');
        }

        // If Lane 2 (Inspection) or inspection task: strictly validate mandatory checklist items
        if ($task['task_type'] === 'inspection' || $task['lane'] === 'lane_2') {
            $check = self::validateInspectionChecklist($pdo, $orderId);
            if (!$check['passed']) {
                throw new Exception($check['message']);
            }
        }

        $ownsTransaction = !$pdo->inTransaction();
        if ($ownsTransaction) $pdo->beginTransaction();
        try {
            if ($task['task_type'] === 'oil_change') {
                self::adjustOilUsage($pdo, $orderId, $actualOilUsed, (int)$oilProductId, $userId, $userName);
            }

            $finishStmt = $pdo->prepare("
                UPDATE order_tasks
                SET status = 'completed', completed_at = CURRENT_TIMESTAMP, completed_by_user_id = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND status = 'in_progress'
            ");
            $finishStmt->execute([$userId, $taskId]);
            if ($finishStmt->rowCount() !== 1) {
                throw new Exception("Task '{$task['title']}' was already completed by another user.");
            }
            AuditLogger::log('TASK_FINISHED', "Technician completed task '{$task['title']}' (Lane: {$task['lane']}) on Order #{$orderId}", 'order_task', (string)$taskId, $userId, $userName);
            if ($ownsTransaction) $pdo->commit();
        } catch (Throwable $e) {
            if ($ownsTransaction && $pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }

        return [
            'success' => true,
            'task_id' => $taskId,
            'message' => "Task '{$task['title']}' completed successfully."
        ];
    }

    /**
     * Finish the entire Technical Job Order.
     * Requires all mandatory inspection items to have a recorded result.
     */
    public static function finishJobOrder(
        PDO $pdo,
        int $orderId,
        int $userId,
        string $userName,
        string $userRole = 'technical',
        ?int $tookLonger = null
    ): array {
        // 1. Require every technical task to be explicitly completed.
        $pendingStmt = $pdo->prepare("SELECT title, lane FROM order_tasks WHERE order_id = ? AND status NOT IN ('completed', 'cancelled') AND task_type NOT IN ('wash', 'qc') ORDER BY sequence ASC, id ASC");
        $pendingStmt->execute([$orderId]);
        $pendingTasks = $pendingStmt->fetchAll(PDO::FETCH_ASSOC);
        if ($pendingTasks) {
            $taskNames = array_map(static function (array $task): string {
                $name = trim((string)($task['title'] ?? 'Technical task'));
                $lane = trim((string)($task['lane'] ?? ''));
                return $lane !== '' ? "{$name} ({$lane})" : $name;
            }, $pendingTasks);
            throw new Exception('Cannot finish job. Complete these tasks first: ' . implode(', ', $taskNames) . '.');
        }

        // 2. Mandatory Checklist Verification
        $inspectionRequired = $pdo->prepare("SELECT COUNT(*) FROM order_tasks WHERE order_id = ? AND task_type = 'inspection' AND status != 'cancelled'");
        $inspectionRequired->execute([$orderId]);
        if ((int)$inspectionRequired->fetchColumn() > 0) {
            $check = self::validateInspectionChecklist($pdo, $orderId);
            if (!$check['passed']) {
                throw new Exception($check['message']);
            }
        }

        // 3. Complete the technical bay transition directly. The washer's generic
        // task sequencer is not suitable here: historical/cancelled wash or QC
        // tasks must never become the next technician step.
        $ownsTransaction = !$pdo->inTransaction();
        if ($ownsTransaction) $pdo->beginTransaction();
        try {
            $forUpdate = $pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql' ? ' FOR UPDATE' : '';
            $orderStmt = $pdo->prepare("SELECT * FROM orders WHERE id = ?" . $forUpdate);
            $orderStmt->execute([$orderId]);
            $order = $orderStmt->fetch(PDO::FETCH_ASSOC);
            if (!$order) throw new Exception('Order not found. Refresh the workstation and try again.');
            if (in_array((string)$order['status'], ['finished', 'paid', 'cancelled'], true)
                || (string)($order['repair_status'] ?? '') === 'finished') {
                throw new Exception("Order #{$orderId} has already been completed.");
            }

            $washStmt = $pdo->prepare("SELECT COUNT(*) FROM order_items oi LEFT JOIN services s ON s.id = oi.service_id
                WHERE oi.order_id = ? AND oi.item_type IN ('service', 'repair')
                  AND (LOWER(COALESCE(s.category, '')) IN ('wash', 'washing', 'washing_services', 'detailing')
                       OR LOWER(COALESCE(oi.service_name, '')) LIKE '%wash%'
                       OR LOWER(COALESCE(oi.service_name, '')) LIKE '%vacuum%')");
            $washStmt->execute([$orderId]);
            $hasWashService = (int)$washStmt->fetchColumn() > 0;

            $bayStmt = $pdo->prepare("SELECT * FROM bays WHERE current_order_id = ? OR (id = ? AND current_order_id = ?)" . $forUpdate);
            $bayStmt->execute([$orderId, (int)($order['bay_id'] ?? 0), $orderId]);
            $bay = $bayStmt->fetch(PDO::FETCH_ASSOC) ?: null;
            if (!$bay) {
                throw new Exception('This vehicle is not assigned to a technical bay. Refresh the workstation and assign it before finishing.');
            }
            $now = date('Y-m-d H:i:s');
            $bayId = $bay ? (int)$bay['id'] : null;
            $bayName = $bay ? (string)$bay['bay_name'] : 'Technical Bay';

            if ($hasWashService) {
                // Reuse the order's single wash job (including a legacy completed
                // row) and unblock it only after all technician work is complete.
                $washTaskStmt = $pdo->prepare("SELECT id FROM order_tasks WHERE order_id = ? AND task_type = 'wash' ORDER BY sequence, id LIMIT 1" . $forUpdate);
                $washTaskStmt->execute([$orderId]);
                $washTaskId = (int)$washTaskStmt->fetchColumn();
                if ($washTaskId > 0) {
                    $pdo->prepare("UPDATE order_tasks SET status = 'waiting', wash_step = 0, bay_id = NULL, started_at = NULL, completed_at = NULL, completed_by_user_id = NULL, updated_at = ? WHERE id = ?")
                        ->execute([$now, $washTaskId]);
                } else {
                    $seqStmt = $pdo->prepare("SELECT COALESCE(MAX(sequence), 0) + 1 FROM order_tasks WHERE order_id = ?");
                    $seqStmt->execute([$orderId]);
                    $sequence = (int)$seqStmt->fetchColumn();
                    $insertWash = $pdo->prepare("INSERT INTO order_tasks (order_id, task_type, title, sequence, status, created_at, updated_at) VALUES (?, 'wash', 'Car Wash Service', ?, 'waiting', ?, ?)");
                    $insertWash->execute([$orderId, $sequence, $now, $now]);
                    $washTaskId = (int)$pdo->lastInsertId();
                }
                $qcStmt = $pdo->prepare("SELECT id FROM order_tasks WHERE order_id = ? AND task_type = 'qc' ORDER BY sequence, id LIMIT 1" . $forUpdate);
                $qcStmt->execute([$orderId]);
                $qcTaskId = (int)$qcStmt->fetchColumn();
                if ($qcTaskId > 0) {
                    $pdo->prepare("UPDATE order_tasks SET status = 'pending_prereq', bay_id = NULL, started_at = NULL, completed_at = NULL, completed_by_user_id = NULL, updated_at = ? WHERE id = ?")
                        ->execute([$now, $qcTaskId]);
                } else {
                    $seqStmt = $pdo->prepare("SELECT COALESCE(MAX(sequence), 0) + 1 FROM order_tasks WHERE order_id = ?");
                    $seqStmt->execute([$orderId]);
                    $pdo->prepare("INSERT INTO order_tasks (order_id, task_type, title, sequence, status, created_at, updated_at) VALUES (?, 'qc', 'Finishing Pad Quality Control (QC)', ?, 'pending_prereq', ?, ?)")
                        ->execute([$orderId, (int)$seqStmt->fetchColumn(), $now, $now]);
                }
                $pdo->prepare("UPDATE orders SET status = 'waiting', repair_status = 'finished', bay_id = NULL WHERE id = ?")
                    ->execute([$orderId]);
                $action = 'sent_to_wash_queue';
                $details = "Technician {$userName} completed the ordered technical work for order #{$order['order_number']}; vehicle released to the wash queue.";
                $message = 'Technical service finished. Vehicle has joined the Wash Queue.';
            } else {
                $pdo->prepare("UPDATE orders SET status = 'finished', repair_status = CASE WHEN repair_status IS NOT NULL THEN 'finished' ELSE repair_status END, finished_at = COALESCE(finished_at, ?), bay_id = NULL WHERE id = ?")
                    ->execute([$now, $orderId]);
                $action = 'finished';
                $details = "Technician {$userName} completed the ordered technical work for order #{$order['order_number']}; vehicle is ready for pickup.";
                $message = 'Technical job completed. Vehicle is ready for pickup.';
            }

            if ($bayId !== null) {
                $pdo->prepare("UPDATE bays SET status = 'free', current_order_id = NULL, occupied_at = NULL, last_freed_at = ?, updated_at = ? WHERE id = ? AND current_order_id = ?")
                    ->execute([$now, $now, $bayId, $orderId]);
            } else {
                $pdo->prepare("UPDATE bays SET status = 'free', current_order_id = NULL, occupied_at = NULL, last_freed_at = ?, updated_at = ? WHERE current_order_id = ?")
                    ->execute([$now, $now, $orderId]);
            }

            $pdo->prepare("INSERT INTO bay_history (order_id, bay_id, bay_name, plate_number, action, performed_by, performed_by_name, performed_by_role, details, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
                ->execute([$orderId, $bayId, $bayName, $order['plate_number'] ?? '', $action, $userId, $userName, $userRole, $details, $now]);

            // Pending requests remain pending for Stock Control; finishing work
            // must not approve or reject them.
            $pendingPartsStmt = $pdo->prepare("SELECT COUNT(*) FROM parts_requests WHERE order_id = ? AND status = 'pending'");
            $pendingPartsStmt->execute([$orderId]);
            $pdo->prepare("UPDATE orders SET has_pending_parts_request = ? WHERE id = ?")
                ->execute([(int)$pendingPartsStmt->fetchColumn() > 0 ? 1 : 0, $orderId]);

            AuditLogger::log('JOB_ORDER_FINISHED', "Technician {$userName} finished Job Order on vehicle Order #{$orderId}. All mandatory checklist items verified.", 'order', (string)$orderId, $userId, $userName, $userRole);
            if ($ownsTransaction) $pdo->commit();
            return ['success' => true, 'order_id' => $orderId, 'is_handshake' => $hasWashService, 'message' => $message];
        } catch (Throwable $e) {
            if ($ownsTransaction && $pdo->inTransaction()) $pdo->rollBack();
            throw $e;
        }
    }

    /**
     * Technician requests spare parts or materials from Warehouse / Stock Control.
     */
    public static function requestParts(
        PDO $pdo,
        int $orderId,
        int $productId,
        int $qty,
        int $userId,
        string $userName,
        ?int $taskId = null,
        ?string $notes = null
    ): array {
        if ($qty <= 0) {
            throw new Exception("Parts request quantity must be at least 1.");
        }

        $pStmt = $pdo->prepare("SELECT id, name_en, stock_qty FROM products WHERE id = ? AND is_active = 1");
        $pStmt->execute([$productId]);
        $prod = $pStmt->fetch(PDO::FETCH_ASSOC);

        if (!$prod) {
            throw new Exception("Product ID {$productId} not found in inventory catalog.");
        }

        $reqUid = generate_unique_id('REQ');

        $stmt = $pdo->prepare("
            INSERT INTO parts_requests (
                request_uid, order_id, task_id, product_id, product_name, qty_requested,
                status, requested_by_id, requested_by_name, requested_at, notes, is_active, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, CURRENT_TIMESTAMP, ?, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
        ");
        $stmt->execute([
            $reqUid,
            $orderId,
            $taskId,
            $productId,
            $prod['name_en'],
            $qty,
            $userId,
            $userName,
            $notes
        ]);

        // Flag order as having pending parts request
        $pdo->prepare("UPDATE orders SET has_pending_parts_request = 1 WHERE id = ?")->execute([$orderId]);

        // Update task status to waiting_parts
        if ($taskId) {
            $pdo->prepare("UPDATE order_tasks SET parts_status = 'waiting_parts' WHERE id = ?")->execute([$taskId]);
        } else {
            $pdo->prepare("UPDATE order_tasks SET parts_status = 'waiting_parts' WHERE order_id = ? AND status NOT IN ('completed', 'cancelled')")->execute([$orderId]);
        }

        AuditLogger::log('PARTS_REQUESTED', "Technician {$userName} requested {$qty}x '{$prod['name_en']}' for Order #{$orderId} ({$reqUid})", 'parts_request', $reqUid, $userId, $userName);

        return [
            'success' => true,
            'request_uid' => $reqUid,
            'product_name' => $prod['name_en'],
            'qty' => $qty,
            'status' => 'pending',
            'message' => "Parts request for {$qty}x '{$prod['name_en']}' submitted. Waiting for Stock Control approval."
        ];
    }

    /**
     * Stock Control approves parts request.
     * Moves stock out with an immutable stock history ledger entry.
     */
    public static function approvePartsRequest(
        PDO $pdo,
        int $requestId,
        int $reviewerId,
        string $reviewerName,
        string $reviewerRole = 'stock_control'
    ): array {
        $isMysql = (Database::getDriver() === 'mysql');
        $startedTx = !$pdo->inTransaction();
        if ($startedTx) {
            $pdo->beginTransaction();
        }

        try {
            $stmt = $pdo->prepare("SELECT * FROM parts_requests WHERE id = ?" . ($isMysql ? " FOR UPDATE" : ""));
            $stmt->execute([$requestId]);
            $req = $stmt->fetch(PDO::FETCH_ASSOC);

            if (!$req) {
                throw new Exception("Parts request ID {$requestId} not found.");
            }

            if ($req['status'] !== 'pending') {
                throw new Exception("Parts request is already {$req['status']}.");
            }

            $prodId = (int)$req['product_id'];
            $qty = max(1, (int)$req['qty_requested']);
            $orderId = (int)$req['order_id'];

            $pStmt = $pdo->prepare("SELECT id, name_en, stock_qty, COALESCE(reserved_qty, 0) AS reserved_qty, price_usd FROM products WHERE id = ?" . ($isMysql ? " FOR UPDATE" : ""));
            $pStmt->execute([$prodId]);
            $prod = $pStmt->fetch(PDO::FETCH_ASSOC);

            if (!$prod) {
                throw new Exception("Product ID {$prodId} not found.");
            }

            $prevStock = (int)$prod['stock_qty'];
            $reservedQty = (int)($prod['reserved_qty'] ?? 0);
            $availableQty = max(0, $prevStock - $reservedQty);
            if ($prevStock < $qty || $availableQty < $qty) {
                throw new Exception("Cannot approve: Available stock ({$availableQty} available, {$prevStock} physical) is insufficient for requested quantity ({$qty}).");
            }

            $newStock = max(0, $prevStock - $qty);

            // Atomically deduct physical stock
            $updProd = $pdo->prepare("UPDATE products SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?");
            $updProd->execute([$qty, $prodId, $qty]);
            if ($updProd->rowCount() === 0) {
                throw new Exception("Cannot approve: Concurrent stock update reduced available inventory.");
            }

            // Get order number for ledger reference
            $oStmt = $pdo->prepare("SELECT order_number FROM orders WHERE id = ?");
            $oStmt->execute([$orderId]);
            $oNum = (string)$oStmt->fetchColumn();

            // Immutable stock movement ledger entry
            $movUid = StockControl::addLedgerEntry(
                $prodId,
                $prod['name_en'],
                'used',
                (float)$qty,
                (float)$prevStock,
                (float)$newStock,
                $oNum ?: "ORD-{$orderId}",
                "Parts request {$req['request_uid']} approved by {$reviewerName} ({$reviewerRole}) for Order #{$orderId}",
                $reviewerId
            );

            // Update parts_request status to approved
            $pdo->prepare("
                UPDATE parts_requests
                SET status = 'approved', reviewed_by_id = ?, reviewed_by_name = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
                WHERE id = ?
            ")->execute([$reviewerId, $reviewerName, $requestId]);

            // Add part to order_items so it is billed/tracked on the order
            $pdo->prepare("
                INSERT INTO order_items (order_id, product_id, service_name, item_type, qty, price_usd)
                VALUES (?, ?, ?, 'spare_part', ?, ?)
            ")->execute([$orderId, $prodId, $prod['name_en'], $qty, (float)$prod['price_usd'] * $qty]);

            // Check if other pending requests remain for this order
            $pendStmt = $pdo->prepare("SELECT COUNT(*) FROM parts_requests WHERE order_id = ? AND status = 'pending'");
            $pendStmt->execute([$orderId]);
            $pendingCount = (int)$pendStmt->fetchColumn();
            if ($pendingCount === 0) {
                $pdo->prepare("UPDATE orders SET has_pending_parts_request = 0 WHERE id = ?")->execute([$orderId]);
            }

            // Update tasks parts_status to 'parts_received'
            $pdo->prepare("UPDATE order_tasks SET parts_status = 'parts_received' WHERE order_id = ?")->execute([$orderId]);

            AuditLogger::log('PARTS_APPROVED', "Stock Control {$reviewerName} approved {$qty}x '{$prod['name_en']}' for Order #{$orderId} ({$req['request_uid']}). Stock deducted from {$prevStock} to {$newStock}.", 'parts_request', $req['request_uid'], $reviewerId, $reviewerName, $reviewerRole);

            if ($startedTx && $pdo->inTransaction()) {
                $pdo->commit();
            }

            return [
                'success' => true,
                'request_uid' => $req['request_uid'],
                'movement_uid' => $movUid,
                'product_name' => $prod['name_en'],
                'new_stock' => $newStock,
                'message' => "Parts request approved! Stock moved out and technician notified ('Parts Received')."
            ];
        } catch (Throwable $e) {
            if ($startedTx && $pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /**
     * Stock Control rejects parts request with mandatory reason.
     */
    public static function rejectPartsRequest(
        PDO $pdo,
        int $requestId,
        string $reason,
        int $reviewerId,
        string $reviewerName,
        string $reviewerRole = 'stock_control'
    ): array {
        $reason = trim($reason);
        if ($reason === '') {
            throw new Exception("A rejection reason is strictly required.");
        }

        $stmt = $pdo->prepare("SELECT * FROM parts_requests WHERE id = ?");
        $stmt->execute([$requestId]);
        $req = $stmt->fetch(PDO::FETCH_ASSOC);

        if (!$req) {
            throw new Exception("Parts request ID {$requestId} not found.");
        }

        if ($req['status'] !== 'pending') {
            throw new Exception("Parts request is already {$req['status']}.");
        }

        $orderId = (int)$req['order_id'];

        $pdo->prepare("
            UPDATE parts_requests
            SET status = 'rejected', review_reason = ?, reviewed_by_id = ?, reviewed_by_name = ?, reviewed_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        ")->execute([$reason, $reviewerId, $reviewerName, $requestId]);

        // Check if other pending requests remain for this order
        $pendingCount = (int)$pdo->query("SELECT COUNT(*) FROM parts_requests WHERE order_id = {$orderId} AND status = 'pending'")->fetchColumn();
        if ($pendingCount === 0) {
            $pdo->prepare("UPDATE orders SET has_pending_parts_request = 0 WHERE id = ?")->execute([$orderId]);
        }

        // Update tasks parts_status to 'request_rejected'
        $pdo->prepare("UPDATE order_tasks SET parts_status = 'request_rejected' WHERE order_id = ?")->execute([$orderId]);

        AuditLogger::log('PARTS_REJECTED', "Stock Control {$reviewerName} rejected parts request {$req['request_uid']} for Order #{$orderId}. Reason: {$reason}", 'parts_request', $req['request_uid'], $reviewerId, $reviewerName, $reviewerRole);

        return [
            'success' => true,
            'request_uid' => $req['request_uid'],
            'reason' => $reason,
            'message' => "Parts request rejected with reason: '{$reason}'."
        ];
    }

    /**
     * Stock Control logs physical inventory count discrepancy.
     */
    public static function logDiscrepancy(
        PDO $pdo,
        int $productId,
        int $countedQty,
        string $reason,
        int $userId,
        string $userName,
        string $userRole = 'stock_control'
    ): array {
        $reason = trim($reason);
        if ($reason === '') {
            throw new Exception("A detailed reason is required to log a stock discrepancy.");
        }

        $pStmt = $pdo->prepare("SELECT id, name_en, stock_qty FROM products WHERE id = ?");
        $pStmt->execute([$productId]);
        $prod = $pStmt->fetch(PDO::FETCH_ASSOC);

        if (!$prod) {
            throw new Exception("Product ID {$productId} not found.");
        }

        $systemQty = (int)$prod['stock_qty'];
        $diff = $countedQty - $systemQty;

        $discUid = generate_unique_id('DISC');
        $deviceName = $_SERVER['HTTP_USER_AGENT'] ?? 'BackOffice';

        $pdo->prepare("
            INSERT INTO stock_discrepancies (
                discrepancy_uid, product_id, product_name, system_qty, counted_qty,
                difference_qty, reason, logged_by_id, logged_by_name, logged_by_role,
                logged_at, device_name, is_active
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, ?, 1)
        ")->execute([
            $discUid,
            $productId,
            $prod['name_en'],
            $systemQty,
            $countedQty,
            $diff,
            $reason,
            $userId,
            $userName,
            $userRole,
            $deviceName
        ]);

        // Adjust physical stock in products table
        $pdo->prepare("UPDATE products SET stock_qty = ? WHERE id = ?")->execute([$countedQty, $productId]);

        // Write correcting line into immutable stock_movements ledger
        $movUid = StockControl::addLedgerEntry(
            $productId,
            $prod['name_en'],
            'adjusted',
            (float)abs($diff),
            (float)$systemQty,
            (float)$countedQty,
            $discUid,
            "Physical count audit discrepancy: {$reason} (Diff: {$diff}) logged by {$userName}",
            $userId
        );

        AuditLogger::log('STOCK_DISCREPANCY', "Stock Control {$userName} recorded physical count discrepancy for '{$prod['name_en']}'. System: {$systemQty}, Counted: {$countedQty}, Diff: {$diff}. Reason: {$reason}", 'product', (string)$productId, $userId, $userName, $userRole);

        return [
            'success' => true,
            'discrepancy_uid' => $discUid,
            'movement_uid' => $movUid,
            'product_name' => $prod['name_en'],
            'system_qty' => $systemQty,
            'counted_qty' => $countedQty,
            'difference' => $diff,
            'message' => "Physical count discrepancy logged. System stock updated from {$systemQty} to {$countedQty}."
        ];
    }
}
