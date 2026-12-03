<?php
declare(strict_types=1);

/**
 * Shared rules for mapping catalog products to technician services.
 */
final class InstallServiceManager
{
    public static function getActiveTechnicianServices(PDO $pdo): array
    {
        $services = $pdo->query("SELECT id, name_en, name_km, category FROM services WHERE is_active = 1 ORDER BY name_en ASC, id ASC")
            ->fetchAll(PDO::FETCH_ASSOC);

        return array_values(array_filter($services, [self::class, 'isTechnicianService']));
    }

    public static function isTechnicianService(array $service): bool
    {
        $category = strtolower(trim((string)($service['category'] ?? '')));
        $name = strtolower(trim((string)($service['name_en'] ?? '')));

        return in_array($category, ['repair', 'maintenance', 'technical', 'oil_change'], true)
            || preg_match('/oil.*change|repair|replacement|tire|tyre|wiper|brake.*pad|battery.*change/i', $name) === 1;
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
}
