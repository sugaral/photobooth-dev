<?php

namespace Photobooth\Utility;

/**
 * Signed filenames for the public photo landing page.
 *
 * Direct /data/images access is intentionally kept for the result canvas, but
 * the public "scan to download" page must not allow guessing other customers'
 * timestamp filenames. A per-installation HMAC is enough for that boundary.
 */
final class ImageTokenUtility
{
    private static function secret(): string
    {
        $file = PathUtility::getAbsolutePath('var/image-token.key');
        if (!is_file($file)) {
            $directory = dirname($file);
            if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
                return '';
            }
            $secret = bin2hex(random_bytes(32));
            if (@file_put_contents($file, $secret, LOCK_EX) === false) {
                return '';
            }
            @chmod($file, 0600);
        }
        $secret = trim((string) @file_get_contents($file));
        return preg_match('/^[a-f0-9]{64}$/', $secret) ? $secret : '';
    }

    public static function token(string $filename): string
    {
        $secret = self::secret();
        if ($secret === '' || $filename === '') {
            return '';
        }
        return substr(hash_hmac('sha256', $filename, $secret), 0, 32);
    }

    public static function verify(string $filename, string $token): bool
    {
        $expected = self::token($filename);
        return $expected !== '' && $token !== '' && hash_equals($expected, strtolower($token));
    }
}
