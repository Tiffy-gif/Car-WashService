<?php
declare(strict_types=1);

require_once dirname(__DIR__, 2) . '/config/app.php';
require_once dirname(__DIR__, 2) . '/core/Database.php';
require_once dirname(__DIR__, 2) . '/core/Auth.php';
require_once dirname(__DIR__, 2) . '/core/Language.php';
require_once dirname(__DIR__, 2) . '/core/Helpers.php';

// Strict server-side permission & role check: Owner & Manager Only
Auth::requirePermission('reports.view');
if (!in_array(Auth::getRole(), ['owner', 'manager'], true)) {
    http_response_code(403);
    die("Permission denied: Cashier Sessions report is visible only to Owner and Manager.");
}

$pageTitle = __('nav_cashier_sessions', 'Cashier Sessions');
$pdo = Database::getInstance();
$curRate = get_exchange_rate();
$pageCssFile = dirname(__DIR__, 2) . '/public/css/cashier-sessions.css';
$pageCssHref = APP_URL . '/public/css/cashier-sessions.css';
$pageCssVersion = is_file($pageCssFile) ? filemtime($pageCssFile) : 1;

// Defensive column existence check for backward compatibility
$hasNeedsReviewCol = false;
$hasReviewReasonCol = false;
try {
    $cols = $pdo->query("SHOW COLUMNS FROM cashier_shifts")->fetchAll(PDO::FETCH_COLUMN);
    $hasNeedsReviewCol = in_array('needs_review', $cols, true);
    $hasReviewReasonCol = in_array('review_reason', $cols, true);
} catch (Throwable $e) {
    $hasNeedsReviewCol = false;
    $hasReviewReasonCol = false;
}

// 1. Resolve Filter Parameters
$period = $_GET['period'] ?? 'this_month';
$startDate = $_GET['start_date'] ?? date('Y-m-01');
$endDate = $_GET['end_date'] ?? date('Y-m-d');
$isValidDate = static function (string $value): bool {
    $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
    return $date instanceof DateTimeImmutable && $date->format('Y-m-d') === $value;
};
if (!$isValidDate((string)$startDate)) $startDate = date('Y-m-01');
if (!$isValidDate((string)$endDate)) $endDate = date('Y-m-d');
$selectedCashier = trim((string)($_GET['cashier_id'] ?? 'all'));
$selectedStatus = trim((string)($_GET['status'] ?? 'all'));
$needsReviewOnly = (isset($_GET['needs_review']) && ($_GET['needs_review'] === '1' || $_GET['needs_review'] === 'yes'));

// Pagination parameters
$page = max(1, (int)($_GET['page'] ?? 1));
$allowedLimits = [8, 15, 25, 50];
$limit = (int)($_GET['limit'] ?? 8);
if (!in_array($limit, $allowedLimits, true)) {
    $limit = 8;
}

// Date where clause
$dateWhere = "";
$dateParams = [];

if ($period === 'today') {
    $dateWhere = " AND DATE(cs.started_at) = CURDATE()";
} elseif ($period === 'yesterday') {
    $dateWhere = " AND DATE(cs.started_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)";
} elseif ($period === 'this_week') {
    $dateWhere = " AND YEARWEEK(cs.started_at, 1) = YEARWEEK(CURDATE(), 1)";
} elseif ($period === 'this_month') {
    $dateWhere = " AND MONTH(cs.started_at) = MONTH(CURDATE()) AND YEAR(cs.started_at) = YEAR(CURDATE())";
} elseif ($period === 'this_year') {
    $dateWhere = " AND YEAR(cs.started_at) = YEAR(CURDATE())";
} elseif ($period === 'all') {
    $dateWhere = "";
} elseif ($period === 'custom' && $startDate && $endDate) {
    $dateWhere = " AND DATE(cs.started_at) BETWEEN ? AND ?";
    $dateParams = [$startDate, $endDate];
} else {
    $period = 'this_month';
    $dateWhere = " AND MONTH(cs.started_at) = MONTH(CURDATE()) AND YEAR(cs.started_at) = YEAR(CURDATE())";
}

// Cashier filter
$cashierWhere = "";
$cashierParams = [];
if ($selectedCashier !== 'all' && is_numeric($selectedCashier) && (int)$selectedCashier > 0) {
    $cashierWhere = " AND cs.cashier_id = ?";
    $cashierParams[] = (int)$selectedCashier;
} else {
    $selectedCashier = 'all';
}

// Status filter
$statusWhere = "";
if ($selectedStatus === 'open') {
    $statusWhere = " AND cs.status = 'open'";
} elseif ($selectedStatus === 'closed') {
    $statusWhere = " AND cs.status = 'closed'";
} elseif ($selectedStatus === 'force_closed') {
    $statusWhere = " AND (cs.status = 'force_closed' OR cs.notes LIKE '%force%' OR cs.notes LIKE '%manager%')";
} else {
    $selectedStatus = 'all';
}

// Needs review SQL expression
$needsReviewSqlFragment = $hasNeedsReviewCol ? "cs.needs_review = 1" : "0 = 1";
$needsReviewCondition = "(
    ({$needsReviewSqlFragment})
    OR cs.status = 'force_closed'
    OR (cs.status = 'closed' AND (cs.counted_cash_usd IS NULL OR cs.notes LIKE '%uncounted%' OR cs.notes LIKE '%not counted%'))
    OR (cs.ended_at IS NOT NULL AND DATE(cs.started_at) != DATE(cs.ended_at))
    OR (cs.status = 'open' AND DATE(cs.started_at) < CURDATE())
    OR TIMESTAMPDIFF(HOUR, cs.started_at, COALESCE(cs.ended_at, NOW())) >= 16
)";

$needsReviewWhere = "";
if ($needsReviewOnly) {
    $needsReviewWhere = " AND {$needsReviewCondition}";
}

// Common WHERE clause
$baseWhere = " WHERE 1=1 {$dateWhere} {$cashierWhere} {$statusWhere} {$needsReviewWhere}";
$baseParams = array_merge($dateParams, $cashierParams);

// 2. Fetch Active Staff / Cashiers for Filter Dropdown
$allCashiers = $pdo->query("
    SELECT id, username, full_name, role 
    FROM users 
    WHERE role IN ('cashier', 'manager', 'owner') 
    ORDER BY full_name ASC
")->fetchAll(PDO::FETCH_ASSOC);

// 3. Compute Summary Statistics for Current Filter Scope (Without Paging)
$summarySql = "
    SELECT 
        COUNT(cs.id) AS total_shifts,
        SUM(CASE WHEN cs.total_difference_usd < 0 THEN ABS(cs.total_difference_usd) ELSE 0 END) AS total_shortage_diff_usd,
        SUM(COALESCE(cs.shortage_owed_usd, 0)) AS total_shortage_owed_usd,
        SUM(CASE WHEN cs.total_difference_usd > 0 THEN cs.total_difference_usd ELSE 0 END) AS total_surplus_usd,
        SUM(CASE WHEN {$needsReviewCondition} THEN 1 ELSE 0 END) AS total_needs_review
    FROM cashier_shifts cs
    {$baseWhere}
";
$sumStmt = $pdo->prepare($summarySql);
$sumStmt->execute($baseParams);
$summaryStats = $sumStmt->fetch(PDO::FETCH_ASSOC) ?: [];

$totalShifts = (int)($summaryStats['total_shifts'] ?? 0);
$totalShortageUsd = (float)($summaryStats['total_shortage_owed_usd'] > 0 ? $summaryStats['total_shortage_owed_usd'] : $summaryStats['total_shortage_diff_usd'] ?? 0.00);
$totalSurplusUsd = (float)($summaryStats['total_surplus_usd'] ?? 0.00);
$totalNeedsReview = (int)($summaryStats['total_needs_review'] ?? 0);

// Calculate Pagination
$totalPages = max(1, (int)ceil($totalShifts / $limit));
if ($page > $totalPages) {
    $page = $totalPages;
}
$offset = ($page - 1) * $limit;

// 4. Handle CSV Export
if (isset($_GET['export']) && $_GET['export'] === 'csv') {
    // Clean output buffer to ensure pure CSV download
    if (ob_get_level()) {
        ob_end_clean();
    }

    $exportSql = "
        SELECT 
            cs.id,
            cs.shift_uid,
            cs.cashier_id,
            cs.cashier_name,
            cs.pos_device_name,
            cs.status,
            cs.started_at,
            cs.ended_at,
            cs.opening_cash_usd,
            cs.opening_cash_khr,
            cs.expected_cash_usd,
            cs.expected_cash_khr,
            cs.counted_cash_usd,
            cs.counted_cash_khr,
            cs.difference_usd,
            cs.difference_khr,
            cs.total_difference_usd,
            cs.shortage_owed_usd,
            cs.notes,
            " . ($hasNeedsReviewCol ? "cs.needs_review" : "0 AS needs_review") . ",
            " . ($hasReviewReasonCol ? "cs.review_reason" : "'' AS review_reason") . ",
            CASE WHEN {$needsReviewCondition} THEN 1 ELSE 0 END AS computed_needs_review
        FROM cashier_shifts cs
        {$baseWhere}
        ORDER BY cs.started_at DESC, cs.id DESC
    ";
    $expStmt = $pdo->prepare($exportSql);
    $expStmt->execute($baseParams);

    $filename = 'cashier_sessions_' . date('Ymd_His') . '.csv';
    header('Content-Type: text/csv; charset=UTF-8');
    header('Content-Disposition: attachment; filename="' . $filename . '"');
    header('Pragma: no-cache');
    header('Expires: 0');

    $out = fopen('php://output', 'w');
    // Output UTF-8 BOM for proper Excel / Khmer rendering
    fputs($out, "\xEF\xBB\xBF");

    // Summary Header
    fputcsv($out, ['--- CASHIER SESSIONS AUDIT SUMMARY ---']);
    fputcsv($out, ['Filter Period', $period, 'Date Range', $startDate . ' to ' . $endDate]);
    fputcsv($out, ['Total Shifts', $totalShifts, 'Total Shortage (USD)', number_format($totalShortageUsd, 2), 'Total Surplus (USD)', number_format($totalSurplusUsd, 2), 'Needs Review Count', $totalNeedsReview]);
    fputcsv($out, []);

    // Column Headers
    fputcsv($out, [
        'Shift ID',
        'Cashier',
        'POS Device',
        'Status',
        'Needs Review',
        'Started At',
        'Ended At',
        'Duration (Hrs)',
        'Opening Cash USD',
        'Opening Cash KHR',
        'Expected Cash USD',
        'Expected Cash KHR',
        'Counted Cash USD',
        'Counted Cash KHR',
        'Difference USD',
        'Difference KHR',
        'Total Diff USD',
        'Shortage Owed USD',
        'Review Reason / Notes'
    ]);

    while ($r = $expStmt->fetch(PDO::FETCH_ASSOC)) {
        $isReview = (int)$r['computed_needs_review'] === 1;
        $duration = '';
        if (!empty($r['started_at'])) {
            $endTimestamp = !empty($r['ended_at']) ? strtotime($r['ended_at']) : time();
            $startTimestamp = strtotime($r['started_at']);
            $hours = round(($endTimestamp - $startTimestamp) / 3600, 1);
            $duration = (string)$hours;
        }

        $countedUsdText = ($r['counted_cash_usd'] !== null) ? number_format((float)$r['counted_cash_usd'], 2) : 'Uncounted';
        $countedKhrText = ($r['counted_cash_khr'] !== null) ? number_format((float)$r['counted_cash_khr'], 0) : 'Uncounted';

        $notesCombined = trim(($r['review_reason'] ? "Review: " . $r['review_reason'] . " | " : "") . ($r['notes'] ?: ''));

        fputcsv($out, [
            $r['shift_uid'],
            $r['cashier_name'],
            $r['pos_device_name'] ?: 'POS Terminal',
            strtoupper($r['status']),
            $isReview ? 'YES' : 'NO',
            $r['started_at'],
            $r['ended_at'] ?: 'Active / Open',
            $duration,
            number_format((float)$r['opening_cash_usd'], 2),
            number_format((float)$r['opening_cash_khr'], 0),
            $r['expected_cash_usd'] !== null ? number_format((float)$r['expected_cash_usd'], 2) : '',
            $r['expected_cash_khr'] !== null ? number_format((float)$r['expected_cash_khr'], 0) : '',
            $countedUsdText,
            $countedKhrText,
            $r['difference_usd'] !== null ? number_format((float)$r['difference_usd'], 2) : '',
            $r['difference_khr'] !== null ? number_format((float)$r['difference_khr'], 0) : '',
            $r['total_difference_usd'] !== null ? number_format((float)$r['total_difference_usd'], 2) : '',
            number_format((float)$r['shortage_owed_usd'], 2),
            $notesCombined
        ]);
    }

    fclose($out);
    exit;
}

// 5. Query Detailed Shifts with Limit and Offset (Pagination)
$shiftsSql = "
    SELECT 
        cs.id,
        cs.shift_uid,
        cs.pos_device_id,
        cs.pos_device_name,
        cs.cashier_id,
        COALESCE(u.full_name, cs.cashier_name, CONCAT('Cashier #', cs.cashier_id)) AS cashier_name,
        u.username AS cashier_username,
        cs.started_at,
        cs.ended_at,
        cs.opening_cash_usd,
        cs.opening_cash_khr,
        cs.exchange_rate,
        cs.expected_cash_usd,
        cs.expected_cash_khr,
        cs.counted_cash_usd,
        cs.counted_cash_khr,
        cs.difference_usd,
        cs.difference_khr,
        cs.total_difference_usd,
        cs.shortage_owed_usd,
        cs.handover_to_cashier_id,
        cs.handover_to_cashier_name,
        cs.status,
        cs.notes,
        " . ($hasNeedsReviewCol ? "cs.needs_review" : "0 AS needs_review") . ",
        " . ($hasReviewReasonCol ? "cs.review_reason" : "'' AS review_reason") . ",
        CASE WHEN {$needsReviewCondition} THEN 1 ELSE 0 END AS computed_needs_review
    FROM cashier_shifts cs
    LEFT JOIN users u ON cs.cashier_id = u.id
    {$baseWhere}
    ORDER BY cs.started_at DESC, cs.id DESC
    LIMIT {$limit} OFFSET {$offset}
";
$shiftStmt = $pdo->prepare($shiftsSql);
$shiftStmt->execute($baseParams);
$shifts = $shiftStmt->fetchAll(PDO::FETCH_ASSOC);

// Helper for pagination links
function buildSessionsUrl(array $overrides = []): string {
    $params = array_merge($_GET, $overrides);
    unset($params['export']);
    return '?' . http_build_query($params);
}

require_once dirname(__DIR__, 2) . '/views/layouts/header.php';
?>

<div class="cashier-sessions-page">
    <header class="page-content-heading sessions-heading">
        <div>
            <h2>Cashier Sessions</h2>
            <p>Review cashier shift openings, close counts, and cash differences.</p>
        </div>
        <div class="sessions-heading-actions">
            <a class="btn btn-secondary" href="<?= APP_URL ?>/index.php?view=shift">
                <i class="fa-solid fa-cash-register" aria-hidden="true"></i> Shifts &amp; Close
            </a>
            <a class="btn btn-secondary" href="<?= APP_URL ?>/index.php?view=cash_movements">
                <i class="fa-solid fa-money-bill-transfer" aria-hidden="true"></i> Cash Movements
            </a>
            <?php if (Auth::can('reports.export')): ?>
                <a class="btn btn-primary sessions-export" href="<?= htmlspecialchars(buildSessionsUrl(['export' => 'csv'])) ?>">
                    <i class="fa-solid fa-download" aria-hidden="true"></i> Export CSV
                </a>
            <?php endif; ?>
        </div>
    </header>

    <section class="sessions-filter-card" aria-label="Filter cashier sessions">
        <form action="<?= APP_URL ?>/index.php" method="GET" class="sessions-filter-form">
            <input type="hidden" name="view" value="cashier_sessions">
            <input type="hidden" name="period" value="custom">
            <div class="sessions-filter-grid">
                <label class="sessions-field">
                    <span>From</span>
                    <input type="date" name="start_date" class="form-input" value="<?= htmlspecialchars((string)$startDate) ?>" required>
                </label>
                <label class="sessions-field">
                    <span>To</span>
                    <input type="date" name="end_date" class="form-input" value="<?= htmlspecialchars((string)$endDate) ?>" required>
                </label>
                <label class="sessions-field">
                    <span>Cashier</span>
                    <select name="cashier_id" class="form-input">
                        <option value="all">All cashiers</option>
                        <?php foreach ($allCashiers as $cashier): ?>
                            <option value="<?= (int)$cashier['id'] ?>" <?= (string)$selectedCashier === (string)$cashier['id'] ? 'selected' : '' ?>>
                                <?= htmlspecialchars($cashier['full_name'] ?: $cashier['username']) ?>
                            </option>
                        <?php endforeach; ?>
                    </select>
                </label>
                <label class="sessions-field">
                    <span>Status</span>
                    <select name="status" class="form-input">
                        <option value="all" <?= $selectedStatus === 'all' ? 'selected' : '' ?>>All statuses</option>
                        <option value="open" <?= $selectedStatus === 'open' ? 'selected' : '' ?>>Open</option>
                        <option value="closed" <?= $selectedStatus === 'closed' ? 'selected' : '' ?>>Closed</option>
                        <option value="force_closed" <?= $selectedStatus === 'force_closed' ? 'selected' : '' ?>>Force ended</option>
                    </select>
                </label>
                <label class="sessions-field">
                    <span>Audit</span>
                    <select name="needs_review" class="form-input">
                        <option value="0" <?= !$needsReviewOnly ? 'selected' : '' ?>>All shifts</option>
                        <option value="1" <?= $needsReviewOnly ? 'selected' : '' ?>>Needs review</option>
                    </select>
                </label>
                <div class="sessions-filter-actions">
                    <button type="submit" class="btn btn-primary">Apply</button>
                    <a class="btn btn-secondary" href="<?= APP_URL ?>/index.php?view=cashier_sessions">Reset</a>
                </div>
            </div>
        </form>
        <?php if ($period === 'custom' && $startDate > $endDate): ?>
            <p class="sessions-filter-error" role="alert">The start date must be on or before the end date.</p>
        <?php endif; ?>
    </section>

    <section class="table-card sessions-table-card" aria-labelledby="sessionsTableTitle">
        <div class="sessions-table-heading">
            <h2 id="sessionsTableTitle">Shifts <span class="sessions-count"><?= number_format($totalShifts) ?></span></h2>
            <div class="sessions-legend" aria-label="Row action legend">
                <span><i class="fa-solid fa-eye" aria-hidden="true"></i> View opening slip</span>
                <span><i class="fa-solid fa-print" aria-hidden="true"></i> Print end slip</span>
                <span><i class="fa-solid fa-money-bill-transfer" aria-hidden="true"></i> Drawer events</span>
                <span class="sessions-rate">Rate 1 USD = <?= number_format((float)$curRate) ?> ៛</span>
            </div>
        </div>

        <div class="table-responsive sessions-table-wrap">
            <table class="pw-table sessions-table">
                <thead>
                    <tr>
                        <th>Shift</th>
                        <th>Cashier</th>
                        <th>Time</th>
                        <th class="table-num">Float</th>
                        <th class="table-num">Expected</th>
                        <th class="table-num">Counted</th>
                        <th class="table-num">Diff</th>
                        <th>Status</th>
                        <th class="sessions-actions-heading">Actions</th>
                    </tr>
                </thead>
                <tbody>
                    <?php if (empty($shifts)): ?>
                        <tr><td colspan="9" class="sessions-empty">No cashier sessions match these filters.</td></tr>
                    <?php else: ?>
                        <?php foreach ($shifts as $shift):
                            $shiftId = (int)$shift['id'];
                            $shiftUid = (string)($shift['shift_uid'] ?: ('CS-' . str_pad((string)$shiftId, 5, '0', STR_PAD_LEFT)));
                            $cashierName = (string)($shift['cashier_name'] ?? 'Unknown cashier');
                            $isOpen = (string)($shift['status'] ?? '') === 'open';
                            $isForceEnded = (string)($shift['status'] ?? '') === 'force_closed'
                                || stripos((string)($shift['notes'] ?? ''), 'force') !== false;
                            $isReview = (int)($shift['computed_needs_review'] ?? 0) === 1;
                            $difference = (float)($shift['total_difference_usd'] ?? $shift['difference_usd'] ?? 0);
                            $shortageOwed = (float)($shift['shortage_owed_usd'] ?? 0);
                            if (abs($difference) < 0.01 && $shortageOwed > 0) $difference = -$shortageOwed;
                            $startedTimestamp = !empty($shift['started_at']) ? strtotime((string)$shift['started_at']) : false;
                            $endedTimestamp = !empty($shift['ended_at']) ? strtotime((string)$shift['ended_at']) : false;
                            $elapsedSeconds = $startedTimestamp ? max(0, ($endedTimestamp ?: time()) - $startedTimestamp) : 0;
                            $durationLabel = number_format($elapsedSeconds / 3600, 1) . ' hrs';
                            $initial = function_exists('mb_substr') ? mb_substr(trim($cashierName), 0, 1) : substr(trim($cashierName), 0, 1);
                            $shiftDate = $startedTimestamp ? date('Y-m-d', $startedTimestamp) : date('Y-m-d');
                            $drawerStartDate = $shiftDate;
                            $drawerEndDate = $endedTimestamp ? date('Y-m-d', $endedTimestamp) : $shiftDate;
                            $drawerUrl = APP_URL . '/index.php?' . http_build_query([
                                'view' => 'cash_movements',
                                'period' => 'custom',
                                'start_date' => $drawerStartDate,
                                'end_date' => $drawerEndDate,
                                'cashier_id' => (string)($shift['cashier_id'] ?? 'all'),
                            ]);
                            $statusLabel = 'Closed';
                            $statusClass = 'is-closed';
                            if ($isOpen) {
                                $statusLabel = 'Open';
                                $statusClass = 'is-open';
                            } elseif ($isForceEnded) {
                                $statusLabel = 'Force ended';
                                $statusClass = 'is-review';
                            } elseif ($shortageOwed > 0.01 || $difference < -0.01) {
                                $statusLabel = 'Owed $' . number_format(max($shortageOwed, abs(min(0, $difference))), 2);
                                $statusClass = 'is-review';
                            } elseif ($isReview) {
                                $statusLabel = 'Needs review';
                                $statusClass = 'is-review';
                            } elseif (abs($difference) <= 0.01 && $shift['counted_cash_usd'] !== null) {
                                $statusLabel = 'Balanced';
                                $statusClass = 'is-open';
                            }
                            $differenceClass = $difference < -0.01 ? 'is-negative' : ($difference > 0.01 ? 'is-positive' : 'is-neutral');
                            $openSlipUrl = APP_URL . '/views/cashier/slip.php?type=open&id=' . $shiftId;
                            $endSlipUrl = APP_URL . '/views/cashier/slip.php?type=end&id=' . $shiftId;
                        ?>
                            <tr>
                                <td>
                                    <a class="sessions-shift-id" href="<?= htmlspecialchars($openSlipUrl) ?>" target="_blank" rel="noopener"><?= htmlspecialchars($shiftUid) ?></a>
                                    <span class="sessions-subtext"><?= htmlspecialchars($shift['pos_device_name'] ?: 'Cashier terminal') ?></span>
                                </td>
                                <td>
                                    <div class="sessions-cashier">
                                        <span class="sessions-avatar" aria-hidden="true"><?= htmlspecialchars((string)$initial) ?></span>
                                        <strong><?= htmlspecialchars($cashierName) ?></strong>
                                    </div>
                                </td>
                                <td>
                                    <span class="sessions-time"><?= $startedTimestamp ? htmlspecialchars(date('d M, H:i', $startedTimestamp)) : '—' ?> → <?= $isOpen ? 'now' : ($endedTimestamp ? htmlspecialchars(date('H:i', $endedTimestamp)) : '—') ?></span>
                                    <span class="sessions-subtext"><?= $isOpen ? 'Active' : htmlspecialchars($durationLabel) ?></span>
                                </td>
                                <td class="table-num">
                                    <strong><?= formatUSD((float)($shift['opening_cash_usd'] ?? 0)) ?></strong>
                                    <span class="sessions-subtext"><?= number_format((int)($shift['opening_cash_khr'] ?? 0)) ?> ៛</span>
                                </td>
                                <td class="table-num">
                                    <?php if ($isOpen || $shift['expected_cash_usd'] === null): ?>—<?php else: ?>
                                        <strong><?= formatUSD((float)$shift['expected_cash_usd']) ?></strong>
                                    <?php endif; ?>
                                </td>
                                <td class="table-num">
                                    <?php if ($isOpen || $shift['counted_cash_usd'] === null): ?>—<?php else: ?>
                                        <strong><?= formatUSD((float)$shift['counted_cash_usd']) ?></strong>
                                    <?php endif; ?>
                                </td>
                                <td class="table-num"><strong class="sessions-difference <?= $differenceClass ?>"><?= $isOpen || $shift['counted_cash_usd'] === null ? '—' : (($difference > 0 ? '+' : '') . formatUSD($difference)) ?></strong></td>
                                <td><span class="sessions-status <?= $statusClass ?>"><i aria-hidden="true"></i><?= htmlspecialchars($statusLabel) ?></span></td>
                                <td>
                                    <div class="sessions-row-actions">
                                        <a class="sessions-action" href="<?= htmlspecialchars($openSlipUrl) ?>" target="_blank" rel="noopener" title="View opening slip" aria-label="View opening slip for <?= htmlspecialchars($shiftUid) ?>"><i class="fa-solid fa-eye" aria-hidden="true"></i></a>
                                        <?php if (!$isOpen): ?>
                                            <a class="sessions-action" href="<?= htmlspecialchars($endSlipUrl) ?>" target="_blank" rel="noopener" title="Print end slip" aria-label="Print end slip for <?= htmlspecialchars($shiftUid) ?>"><i class="fa-solid fa-print" aria-hidden="true"></i></a>
                                        <?php else: ?>
                                            <span class="sessions-action is-disabled" aria-disabled="true" title="End slip is available after the shift closes"><i class="fa-solid fa-print" aria-hidden="true"></i></span>
                                        <?php endif; ?>
                                        <a class="sessions-action is-orange" href="<?= htmlspecialchars($drawerUrl) ?>" title="View drawer events for this cashier and shift date" aria-label="View drawer events for <?= htmlspecialchars($shiftUid) ?>"><i class="fa-solid fa-money-bill-transfer" aria-hidden="true"></i></a>
                                    </div>
                                </td>
                            </tr>
                        <?php endforeach; ?>
                    <?php endif; ?>
                </tbody>
            </table>
        </div>

        <footer class="table-pagination sessions-pagination">
            <div class="sessions-pagination-info">
                <?= sprintf('Showing %d–%d of %d', $totalShifts > 0 ? $offset + 1 : 0, min($offset + $limit, $totalShifts), $totalShifts) ?>
            </div>
            <div class="table-pagination-controls sessions-pagination-controls">
                <label class="table-pagination-rows">Rows
                    <select class="form-input sessions-limit" aria-label="Rows per page" onchange="window.location.href=this.value">
                        <?php foreach ($allowedLimits as $pageLimit): ?>
                            <option value="<?= htmlspecialchars(buildSessionsUrl(['page' => 1, 'limit' => $pageLimit])) ?>" <?= $limit === $pageLimit ? 'selected' : '' ?>><?= $pageLimit ?></option>
                        <?php endforeach; ?>
                    </select>
                </label>
                <?php if ($totalPages > 1): ?>
                <div class="table-pagination-pages table-pagination-page-list sessions-pages" aria-label="Pagination">
                    <?php if ($page > 1): ?>
                        <a class="table-pagination-button sessions-page-button" href="<?= htmlspecialchars(buildSessionsUrl(['page' => $page - 1])) ?>" aria-label="Previous page"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></a>
                    <?php else: ?>
                        <span class="table-pagination-button sessions-page-button is-disabled" aria-disabled="true"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></span>
                    <?php endif; ?>
                    <?php
                    $startPage = max(1, min($page - 1, $totalPages - 2));
                    $endPage = min($totalPages, max(3, $page + 1));
                    for ($pageNumber = $startPage; $pageNumber <= $endPage; $pageNumber++):
                    ?>
                        <a class="table-pagination-button sessions-page-button <?= $pageNumber === $page ? 'is-current active' : '' ?>" href="<?= htmlspecialchars(buildSessionsUrl(['page' => $pageNumber])) ?>" <?= $pageNumber === $page ? 'aria-current="page"' : '' ?>><?= $pageNumber ?></a>
                    <?php endfor; ?>
                    <?php if ($page < $totalPages): ?>
                        <a class="table-pagination-button sessions-page-button" href="<?= htmlspecialchars(buildSessionsUrl(['page' => $page + 1])) ?>" aria-label="Next page"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></a>
                    <?php else: ?>
                        <span class="table-pagination-button sessions-page-button is-disabled" aria-disabled="true"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></span>
                    <?php endif; ?>
                </div>
                <?php endif; ?>
            </div>
        </footer>
    </section>
</div>
<?php require_once dirname(__DIR__, 2) . '/views/layouts/footer.php'; ?>
