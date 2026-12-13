<?php

namespace Photobooth\Utility;

/**
 * Resolve the URL that a customer's phone should open after scanning.
 *
 * The old config hard-coded 192.168.137.1, which is only the Windows ICS
 * gateway and breaks when the machine is on a normal LAN or another adapter.
 */
final class PublicUrlUtility
{
    public static function localIpv4(): string
    {
        // The hotspot helper writes the ICS gateway address here; it is more
        // reliable than hostname resolution on Windows.
        $runFile = \Photobooth\Utility\PathUtility::getAbsolutePath('var/run/hotspot-ip.txt');
        if (is_file($runFile)) {
            $candidate = trim((string) @file_get_contents($runFile));
            if (filter_var($candidate, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
                return $candidate;
            }
        }

        $hostname = gethostname() ?: '';
        $addresses = $hostname !== '' ? (gethostbynamel($hostname) ?: []) : [];
        if (!empty($_SERVER['SERVER_ADDR']) && $_SERVER['SERVER_ADDR'] !== '127.0.0.1') {
            $addresses[] = (string) $_SERVER['SERVER_ADDR'];
        }

        $private = [];
        foreach (array_unique($addresses) as $address) {
            if (!filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
                continue;
            }
            if ($address === '192.168.137.1') {
                return $address;
            }
            if (str_starts_with($address, '10.')
                || str_starts_with($address, '192.168.')
                || preg_match('/^172\.(1[6-9]|2\d|3[01])\./', $address)
            ) {
                $private[] = $address;
            }
        }

        if (!empty($private)) {
            return $private[0];
        }
        return '127.0.0.1';
    }

    public static function webPort(): int
    {
        $envPort = getenv('PHOTOBOOTH_WEB_PORT');
        if (is_string($envPort) && ctype_digit(trim($envPort))) {
            return (int) trim($envPort);
        }
        $serverPort = (int) ($_SERVER['SERVER_PORT'] ?? 8000);
        return $serverPort > 0 ? $serverPort : 8000;
    }

    /**
     * Return the base URL ending with "photo.php?image=".
     */
    public static function imageBaseUrl(array $config): string
    {
        $configured = trim((string) ($config['qr']['url'] ?? ''));
        $isPlaceholder = $configured === ''
            || str_contains($configured, '192.168.137.1')
            || str_contains($configured, '127.0.0.1')
            || str_contains($configured, 'localhost');

        if (!$isPlaceholder) {
            return $configured;
        }

        $scheme = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ? 'https' : 'http';
        return $scheme . '://' . self::localIpv4() . ':' . self::webPort() . '/photo.php?image=';
    }
}
