<?php
putenv('ALLOW_MAIN_DB_CLI=true');
require dirname(__DIR__) . '/config/app.php';
require_once dirname(__DIR__) . '/core/Database.php';
$pdo = Database::getInstance();
$stmt = $pdo->prepare('SELECT id, order_number, plate_number, vehicle_type FROM orders WHERE order_number = ? AND plate_number = ?');
$stmt->execute(['ORD-261201-003', '3A-9876']);
$order = $stmt->fetch(PDO::FETCH_ASSOC);
if (!$order) {
    echo "ORDER_NOT_FOUND\n";
    exit(2);
}
$check = $pdo->prepare('SELECT item_key, item_name, status FROM inspection_checklists WHERE order_id = ? ORDER BY id');
$check->execute([(int)$order['id']]);
echo json_encode(['order' => $order, 'checklists' => $check->fetchAll(PDO::FETCH_ASSOC)], JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);
