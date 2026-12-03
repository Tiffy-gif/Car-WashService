<?php
declare(strict_types=1);

/**
 * Shared rules for mapping catalog products to technician services.
 */
final class InstallServiceManager
{
    /**
     * Single source of truth for whether a service belongs to Wash Bay or Technician Bay.
     * Explicit category work_area always overrides legacy slug/name heuristics.
     */
    public static function classifyServiceWorkArea(array $service): string
    {
        $workArea = strtolower(trim((string)($service['work_area'] ?? $service['category_work_area'] ?? '')));
        if ($workArea === 'wash' || $workArea === 'technician') {
            return $workArea;
        }

        $category = strtolower(trim((string)($service['category'] ?? $service['service_category'] ?? '')));
        if (in_array($category, ['repair', 'maintenance', 'technical', 'oil_change', 'oil'], true)) {
            return 'technician';
        }
        if (in_array($category, ['wash', 'washing', 'washing_services', 'detailing', 'care'], true)) {
            return 'wash';
        }

        $name = strtolower(trim((string)($service['name_en'] ?? $service['service_name'] ?? '')));
        if (preg_match('/oil.*change|oil.*service|repair|replacement|tire|tyre|wheel balance|brake.*pad|battery.*change|wiper/i', $name) === 1) {
            return 'technician';
        }

        return 'wash';
    }

    /**
     * Resolve exact order_tasks.task_type ('oil_change' vs 'repair') for a technician service.
     */
    public static function resolveTechnicianTaskType(array $service): string
    {
        $name = strtolower(trim((string)($service['name_en'] ?? $service['service_name'] ?? '')));
        if (str_contains($name, 'oil change') || str_contains($name, 'oil service') || $name === 'oil') {
            return 'oil_change';
        }
        return 'repair';
    }

    public static function getActiveTechnicianServices(PDO $pdo): array
    {
        try {
            $services = $pdo->query("
                SELECT s.id, s.name_en, s.name_km, s.category, s.category_id, c.work_area
                FROM services s
                LEFT JOIN categories c ON (s.category_id = c.id OR (s.category_id IS NULL AND c.type = 'service' AND c.code = s.category))
                WHERE s.is_active = 1
                ORDER BY s.name_en ASC, s.id ASC
            ")->fetchAll(PDO::FETCH_ASSOC);
        } catch (Throwable $e) {
            $services = $pdo->query("SELECT id, name_en, name_km, category, category_id FROM services WHERE is_active = 1 ORDER BY name_en ASC, id ASC")
                ->fetchAll(PDO::FETCH_ASSOC);
        }

        return array_values(array_filter($services, [self::class, 'isTechnicianService']));
    }

    public static function isTechnicianService(array $service): bool
    {
        return self::classifyServiceWorkArea($service) === 'technician';
    }

    public static function categoryNeedsInstallMapping(array $category): bool
    {
        $key = strtolower((string)($category['code'] ?? '') . ' ' . (string)($category['name_en'] ?? ''));
        return preg_match('/engine.?oil|oil.?filter|tire|tyre|wiper|battery|brake.?pad/', $key) === 1;
    }

    public static function serviceMatchesProductCategory(array $category, array $service): bool
    {
        $categoryKey = strtolower((string)($category['code'] ?? '') . ' ' . (string)($category['name_en'] ?? ''));
        $serviceName = strtolower((string)($service['name_en'] ?? ''));

        if (preg_match('/engine.?oil|oil.?filter/', $categoryKey) === 1) {
            return preg_match('/oil.*change|oil.*filter/', $serviceName) === 1;
        }
        if (preg_match('/tire|tyre/', $categoryKey) === 1) {
            return preg_match('/tire|tyre/', $serviceName) === 1;
        }
        if (str_contains($categoryKey, 'wiper')) {
            return str_contains($serviceName, 'wiper');
        }
        if (str_contains($categoryKey, 'battery')) {
            return str_contains($serviceName, 'battery');
        }
        if (preg_match('/brake.?pad/', $categoryKey) === 1) {
            return str_contains($serviceName, 'brake');
        }

        // Broad categories such as Spare Parts & Hardware should use a
        // product-level override because one category can contain many jobs.
        return false;
    }

    /**
     * Resolve effective technician service ID for a product (product override first, then category default).
     */
    public static function resolveProductInstallServiceId(array $product, ?array $category = null): int
    {
        $productServiceId = (int)($product['install_service_id'] ?? 0);
        if ($productServiceId > 0) {
            return $productServiceId;
        }
        return (int)($category['install_service_id'] ?? 0);
    }

    /**
     * Determine whether a product normally requires technician installation (e.g. oils, filters, spare parts).
     */
    public static function productNeedsInstallMapping(array $product, ?array $category = null): bool
    {
        if ($category && self::categoryNeedsInstallMapping($category)) {
            return true;
        }
        $catCode = strtolower(trim((string)($product['category'] ?? ($category['code'] ?? ''))));
        if ($catCode === 'spare_part') {
            return true;
        }
        $name = strtolower(trim((string)($product['name_en'] ?? '')));
        return preg_match('/brake.?pad|wiper|battery|bulb|headlight|tail.?light|tire|tyre|inner.?tube|patch.?kit|oil.?filter|engine.?oil/i', $name) === 1;
    }

    /**
     * Match a spare-part product to its corresponding active technician service ID.
     */
    public static function suggestInstallServiceIdForProduct(array $product, array $technicianServices): ?int
    {
        $catCode = strtolower(trim((string)($product['category'] ?? '')));
        $name = strtolower(trim((string)($product['name_en'] ?? '')));

        $patterns = [];
        if (str_contains($name, 'brake') && str_contains($name, 'pad')) {
            $patterns = ['/brake\s*pad\s*replacement/i', '/brake/i'];
        } elseif (str_contains($name, 'wiper')) {
            $patterns = ['/wiper/i'];
        } elseif (str_contains($name, 'battery')) {
            $patterns = ['/battery/i'];
        } elseif (str_contains($name, 'bulb') || str_contains($name, 'headlight') || str_contains($name, 'tail')) {
            $patterns = ['/bulb/i', '/headlight/i'];
        } elseif (str_contains($name, 'tire') || str_contains($name, 'tyre') || str_contains($name, 'tube') || str_contains($name, 'patch')) {
            $patterns = ['/tire\s*change/i', '/tire|tyre/i'];
        } elseif (in_array($catCode, ['engine_oil', 'oil_filter'], true)) {
            $patterns = ['/oil\s*change/i'];
        }

        foreach ($patterns as $regex) {
            foreach ($technicianServices as $svc) {
                $svcName = (string)($svc['name_en'] ?? '');
                if (preg_match($regex, $svcName) === 1) {
                    return (int)$svc['id'];
                }
            }
        }
        return null;
    }
}
