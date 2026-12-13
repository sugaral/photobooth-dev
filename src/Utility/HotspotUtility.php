<?php

namespace Photobooth\Utility;

use Photobooth\Service\LoggerService;

class HotspotUtility
{
    private const DEBOUNCE_SECONDS = 15;

    /**
     * Ask the interactive-session hotspot watcher to start Windows Mobile Hotspot.
     *
     * PHP runs in a restricted token and cannot call the WinRT tethering API
     * directly. The watcher runs in the normal desktop session and performs
     * the privileged WinRT calls.
     */
    public static function ensureStarted(?array $config = null, bool $waitForIp = false): bool
    {
        if (PHP_OS_FAMILY !== 'Windows') {
            return false;
        }

        if ($config === null) {
            global $config;
        }

        $ssid = (string)($config['webserver']['ssid'] ?? 'photobooth');
        $passphrase = (string)($config['qr']['wifi_password'] ?? '88888888');

        if ($ssid === '' || $passphrase === '') {
            return false;
        }

        $runDir = PathUtility::getAbsolutePath('var/run');
        if (!is_dir($runDir)) {
            @mkdir($runDir, 0755, true);
        }

        $stampFile = $runDir . DIRECTORY_SEPARATOR . 'hotspot_triggered.timestamp';
        $now = time();

        if (!$waitForIp && file_exists($stampFile)) {
            $lastTriggered = (int)@file_get_contents($stampFile);
            if ($lastTriggered > 0 && ($now - $lastTriggered) < self::DEBOUNCE_SECONDS) {
                return true;
            }
        }

        $request = [
            'ssid' => $ssid,
            'pass' => $passphrase,
            'at' => $now . '-' . bin2hex(random_bytes(4)),
        ];
        $requestFile = $runDir . DIRECTORY_SEPARATOR . 'hotspot-request.json';
        $configFile = $runDir . DIRECTORY_SEPARATOR . 'hotspot-config.json';
        @file_put_contents(
            $configFile,
            json_encode(['ssid' => $ssid, 'pass' => $passphrase], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            LOCK_EX
        );
        $written = @file_put_contents(
            $requestFile,
            json_encode($request, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE),
            LOCK_EX
        );

        if ($written === false) {
            return false;
        }

        @file_put_contents($stampFile, (string)$now);

        if ($waitForIp) {
            self::waitForIp($runDir . DIRECTORY_SEPARATOR . 'hotspot-ip.txt', $now, 12.0);
        }

        try {
            LoggerService::getInstance()->getLogger('hotspot')->info('On-demand mobile hotspot requested', [
                'ssid' => $ssid,
                'wait_for_ip' => $waitForIp,
            ]);
        } catch (\Throwable) {
        }

        return true;
    }

    private static function waitForIp(string $ipFile, int $startedAt, float $timeoutSeconds): void
    {
        $deadline = microtime(true) + $timeoutSeconds;
        while (microtime(true) < $deadline) {
            clearstatcache(true, $ipFile);
            if (is_file($ipFile) && @filemtime($ipFile) >= $startedAt) {
                return;
            }
            usleep(250000);
        }
    }
}
