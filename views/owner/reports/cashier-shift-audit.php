    <?php if ($reportKey === 'cancelled_orders'): ?>
    <!-- 6. CANCELLED ORDERS & LOST REVENUE REPORT (Owner & Manager Only) -->
    <?php if ($canViewCancelReport): ?>
    <div class="report-table-card" id="cancellations_report" style="margin-top: 24px;">
        <div class="report-table-header">
            <div>
                <h3 class="report-table-title">
                    <i class="fa-solid fa-ban" style="color: #dc2626;"></i>
                    <?= htmlspecialchars(__('cancel_report_title', 'Cancelled Orders & Lost Revenue')) ?>
                </h3>
                <p class="text-xs text-muted" style="margin: 4px 0 0;">
                    Review cancelled orders, lost sales value, and who approved each cancellation.
                </p>
            </div>
            <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap;">
                <div style="background: #fef2f2; border: 1px solid #fecaca; padding: 6px 14px; border-radius: var(--radius-sm); font-size: 12px; color: #991b1b;">
                    <span>Total Cancellations:</span> <strong style="font-size: 14px; font-weight: 800;"><?= $totalCancelledCount ?></strong>
                </div>
                <div style="background: #fff7ed; border: 1px solid #fed7aa; padding: 6px 14px; border-radius: var(--radius-sm); font-size: 12px; color: #c2410c;">
                    <span>Lost Revenue:</span> <strong style="font-size: 14px; font-weight: 800;"><?= formatUSD($totalLostRevenueUsd) ?></strong>
                    <span class="text-xs" style="color: #ea580c;">(<?= formatKHR($totalLostRevenueKhr) ?>)</span>
                </div>
                <?php if (Auth::can('reports.export')): ?>
                <a href="?view=reports&period=<?= urlencode($period) ?>&start_date=<?= urlencode($startDate) ?>&end_date=<?= urlencode($endDate) ?>&export=cancellations" class="btn btn-secondary btn-sm" title="Download cancellation spreadsheet (CSV)">
                    <i class="fa-solid fa-file-csv mr-1" style="color: #dc2626;"></i> <?= htmlspecialchars(__('export_cancellations_csv', 'CSV Export')) ?>
                </a>
                <?php endif; ?>
            </div>
        </div>

        <div class="table-responsive-clean">
                <table class="table pw-table js-paginated-table">
                    <thead>
                        <tr>
                            <th style="min-width: 150px;">Order</th>
                            <th style="min-width: 145px;">Cancelled At</th>
                            <th style="min-width: 170px;">Customer / Vehicle</th>
                            <th style="min-width: 120px;" class="table-num">Order Total</th>
                            <th style="min-width: 210px;">Cancellation Reason</th>
                            <th style="min-width: 180px;">Cancelled / Approved By</th>
                            <th style="min-width: 150px;">POS Device</th>
                        </tr>
                    </thead>
                    <tbody>
                        <?php if (empty($allCancelledOrders)): ?>
                            <tr>
                                <td colspan="7" style="text-align: center; color: var(--text-muted); padding: 32px;">
                                    <i class="fa-solid fa-circle-check" style="color: #16a34a; font-size: 24px; margin-bottom: 8px; display: block;"></i>
                                    No orders were cancelled during this period.
                                </td>
                            </tr>
                        <?php else: ?>
                            <?php foreach ($allCancelledOrders as $cord):
                                $cTime = $cord['cancelled_at'] ?: $cord['created_at'];
                                $cancellerName = $cord['canceller_name'] ?: 'Staff';
                                $cancellerUsername = trim((string)($cord['canceller_username'] ?? ''));
                                $approverName = trim((string)($cord['approver_name'] ?? ''));
                                $deviceText = $cord['device_name'] ?: 'Back Office Web';
                                $plateNumber = trim((string)($cord['plate_number'] ?? ''));
                            ?>
                                <tr>
                                    <td>
                                        <strong style="color: var(--text-main);">#<?= htmlspecialchars((string)$cord['order_number']) ?></strong>
                                    </td>
                                    <td>
                                        <strong><?= htmlspecialchars(date('d M Y', strtotime($cTime))) ?></strong>
                                        <div class="text-xs text-muted"><?= htmlspecialchars(date('h:i A', strtotime($cTime))) ?></div>
                                    </td>
                                    <td>
                                        <strong><?= htmlspecialchars($cord['customer_name'] ?: 'Guest Customer') ?></strong>
                                        <div class="text-xs text-muted">Plate: <?= htmlspecialchars($plateNumber !== '' ? $plateNumber : 'N/A') ?></div>
                                    </td>
                                    <td class="table-num">
                                        <strong style="color: var(--text-main);"><?= formatUSD((float)($cord['total_usd'] ?? 0)) ?></strong>
                                        <div class="text-xs text-muted"><?= formatKHR((int)($cord['total_khr'] ?? 0)) ?></div>
                                    </td>
                                    <td>
                                        <?php if ($cord['report_cat_key'] === 'other_old'): ?>
                                            <span class="badge badge-slate" style="font-size: 11px;"><?= htmlspecialchars($cord['report_cat_label']) ?></span>
                                        <?php elseif ($cord['report_cat_key'] === 'other'): ?>
                                            <span class="badge badge-amber" style="font-size: 11px;"><?= htmlspecialchars($cord['report_cat_label']) ?></span>
                                        <?php else: ?>
                                            <span class="badge badge-danger" style="font-size: 11px;"><?= htmlspecialchars($cord['report_cat_label']) ?></span>
                                        <?php endif; ?>
                                        <div class="text-xs text-muted" style="margin-top: 5px; white-space: normal; max-width: 320px;">
                                            <?= htmlspecialchars($cord['cancel_reason'] ?: 'No additional note') ?>
                                        </div>
                                    </td>
                                    <td>
                                        <strong><?= htmlspecialchars($cancellerName) ?></strong>
                                        <?php if ($cancellerUsername !== ''): ?>
                                            <div class="text-xs text-muted">@<?= htmlspecialchars($cancellerUsername) ?></div>
                                        <?php endif; ?>
                                        <?php if ($approverName !== '' && $approverName !== $cancellerName): ?>
                                            <div class="text-xs text-muted">Approved by <?= htmlspecialchars($approverName) ?></div>
                                        <?php endif; ?>
                                    </td>
                                    <td>
                                        <span><i class="fa-solid fa-tablet-screen-button mr-1 text-muted"></i><?= htmlspecialchars($deviceText) ?></span>
                                    </td>
                                </tr>
                            <?php endforeach; ?>
                        <?php endif; ?>
                    </tbody>
                </table>
    </div>
    <?php endif; ?>

    <?php endif; ?>

