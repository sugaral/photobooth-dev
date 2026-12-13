<?php

namespace Photobooth\Service;

/**
 * Reads the printers installed on the kiosk host so the admin panel can show
 * a dropdown instead of asking the operator to type an exact Windows name.
 */
final class PrinterService
{
    private const CACHE_TTL = 5;

    public static function getOptions(string $current = ''): array
    {
        $options = ['' => '未选择（使用系统默认打印机）'];
        $printers = self::listPrinters();
        $default = $printers['default'] ?? '';
        foreach ($printers['names'] as $name) {
            $label = $name;
            if ($default !== '' && strcasecmp($default, $name) === 0) {
                $label .= '（系统默认）';
            }
            $options[$name] = $label;
        }

        if ($current !== '' && !isset($options[$current])) {
            $options[$current] = $current . '（当前配置，未检测到）';
        }
        if (count($options) === 1) {
            $options[''] = '未检测到本机打印机，请安装驱动后刷新本页';
        }

        return $options;
    }

    /**
     * @return array{names: string[], default: string}
     */
    public static function listPrinters(): array
    {
        $cacheFile = \Photobooth\Utility\PathUtility::getAbsolutePath('var/run/printers.json');
        if (is_file($cacheFile) && (time() - (int) @filemtime($cacheFile)) < self::CACHE_TTL) {
            $cached = json_decode((string) @file_get_contents($cacheFile), true);
            if (is_array($cached) && isset($cached['names']) && is_array($cached['names'])) {
                return [
                    'names' => array_values(array_filter(array_map('strval', $cached['names']))),
                    'default' => (string) ($cached['default'] ?? ''),
                ];
            }
        }

        $result = ['names' => [], 'default' => ''];
        if (PHP_OS_FAMILY === 'Windows') {
            $result = self::readWindowsPrinters();
        } else {
            $result = self::readLinuxPrinters();
        }

        try {
            $dir = dirname($cacheFile);
            if (!is_dir($dir)) {
                @mkdir($dir, 0700, true);
            }
            @file_put_contents($cacheFile, json_encode($result, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES), LOCK_EX);
        } catch (\Throwable $error) {
            // A cache failure must not break the settings page.
        }

        return $result;
    }

    private static function readWindowsPrinters(): array
    {
        $script = <<<'POWERSHELL'
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$names = @(Get-Printer -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name)
$default = ''
try {
    $default = (Get-CimInstance Win32_Printer -ErrorAction SilentlyContinue | Where-Object { $_.Default -eq $true } | Select-Object -First 1 -ExpandProperty Name)
} catch {}
[pscustomobject]@{ names = $names; default = [string]$default } | ConvertTo-Json -Compress -Depth 3
POWERSHELL;

        return self::runPowerShellJson($script);
    }

    private static function readLinuxPrinters(): array
    {
        $names = [];
        $default = '';
        $list = @shell_exec('lpstat -a 2>/dev/null');
        foreach (preg_split('/\r?\n/', (string) $list) ?: [] as $line) {
            if (preg_match('/^(\S+)\s+/', trim($line), $match)) {
                $names[] = $match[1];
            }
        }
        $defaultLine = trim((string) @shell_exec('lpstat -d 2>/dev/null'));
        if (preg_match('/:\s*(\S+)\s*$/', $defaultLine, $match)) {
            $default = $match[1];
        }
        return ['names' => array_values(array_unique($names)), 'default' => $default];
    }

    private static function runPowerShellJson(string $script): array
    {
        $encoded = base64_encode((string) iconv('UTF-8', 'UTF-16LE', $script));
        if ($encoded === '') {
            return ['names' => [], 'default' => ''];
        }
        $command = 'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' . $encoded . ' 2>NUL';
        $raw = trim((string) @shell_exec($command));
        if ($raw === '') {
            return ['names' => [], 'default' => ''];
        }
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            return ['names' => [], 'default' => ''];
        }
        $names = [];
        $decodedNames = $decoded['names'] ?? [];
        if (is_string($decodedNames)) {
            $decodedNames = [$decodedNames];
        }
        if (!is_array($decodedNames)) {
            $decodedNames = [];
        }
        foreach ($decodedNames as $name) {
            $name = trim((string) $name);
            if ($name !== '') {
                $names[] = $name;
            }
        }
        return [
            'names' => array_values(array_unique($names)),
            'default' => trim((string) ($decoded['default'] ?? '')),
        ];
    }
}
