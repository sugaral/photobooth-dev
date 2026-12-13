<?php

/** @var array $config */

use Photobooth\Service\RemoteStorageService;
use Photobooth\Utility\HotspotUtility;
use Photobooth\Utility\ImageTokenUtility;
use Photobooth\Utility\PathUtility;
use Photobooth\Utility\PublicUrlUtility;
use Photobooth\Utility\QrCodeUtility;

require_once __DIR__ . '/../lib/boot.php';

HotspotUtility::ensureStarted($config, true);

if (isset($_GET['wifi']) && $_GET['wifi'] === '1') {
    $ssid = (string)($config['webserver']['ssid'] ?? '');
    $password = (string)($config['qr']['wifi_password'] ?? '');
    if ($ssid === '') {
        http_response_code(400);
        echo 'No Wi-Fi SSID configured.';
        exit();
    }
    $escape = static function (string $value): string {
        return str_replace(['\\', ';', ',', ':', '"'], ['\\\\', '\\;', '\\,', '\\:', '\\"'], $value);
    };
    $payload = 'WIFI:T:WPA;S:' . $escape($ssid) . ';P:' . $escape($password) . ';;';
    try {
        $result = QrCodeUtility::create($payload);
        header('Content-Type: ' . $result->getMimeType());
        echo $result->getString();
    } catch (\Exception $e) {
        http_response_code(500);
        echo 'Error generating QR Code.';
        if ($config['dev']['loglevel'] > 1) {
            echo $e->getMessage();
        }
    }
    exit();
}

$filename = (isset($_GET['filename']) && $_GET['filename']) != '' ? $_GET['filename'] : false;
if ($filename) {
    $filename = basename((string)$filename);
    if ($filename === '' || !preg_match('/^[A-Za-z0-9._-]+$/', $filename)) {
        http_response_code(400);
        echo 'Invalid filename.';
        exit();
    }
    $url = PublicUrlUtility::imageBaseUrl($config);
    if ($config['ftp']['enabled'] && $config['ftp']['useForQr']) {
        $remoteStorageService = RemoteStorageService::getInstance();
        $url = $remoteStorageService->getWebpageUri();
        if ($config['qr']['append_filename']) {
            $url .= '/images/';
        }
    }
    if ($config['qr']['append_filename']) {
        $url .= $filename;
        $token = ImageTokenUtility::token($filename);
        if ($token !== '') {
            $url .= (str_contains($url, '?') ? '&' : '?') . 't=' . $token;
        }
    }
    $url = PathUtility::getPublicPath($url, true);
    try {
        $result = QrCodeUtility::create($url);
        header('Content-Type: ' . $result->getMimeType());
        echo $result->getString();
    } catch (\Exception $e) {
        http_response_code(500);
        echo 'Error generating QR Code.';
        if ($config['dev']['loglevel'] > 1) {
            echo $e->getMessage();
        }
    }

} else {
    http_response_code(400);
    echo 'No filename defined.';
}
exit();
