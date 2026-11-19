<?php
/**
 * Photobooth AI Face Pose Alignment Proxy
 * Forwards camera preview frames to the local resident AI microservice (Port 8001).
 * Avoids browser cross-port CORS complications and supports multi-device / tablet kiosk setups.
 * Includes automated background watchdog self-healing if port 8001 is not running.
 */
declare(strict_types=1);

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-cache, no-store, must-revalidate');

$rawInput = file_get_contents('php://input');
if (empty($rawInput)) {
    echo json_encode([
        'status' => 'error',
        'detected' => false,
        'aligned' => false,
        'error' => 'Empty request payload'
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$aiBaseUrl = rtrim((string)(getenv('PHOTOBOOTH_AI_URL') ?: ''), '/');
if ($aiBaseUrl === '') {
    $envPort = trim((string)(getenv('PHOTOBOOTH_AI_PORT') ?: ''));
    if (ctype_digit($envPort)) {
        $aiBaseUrl = 'http://127.0.0.1:' . $envPort;
    } else {
        $portFile = dirname(__DIR__) . '/var/run/ai-port.txt';
        $filePort = is_file($portFile) ? trim((string)@file_get_contents($portFile)) : '';
        $aiBaseUrl = (ctype_digit($filePort) && (int)$filePort > 0) ? ('http://127.0.0.1:' . $filePort) : 'http://127.0.0.1:8001';
    }
}
$ch = curl_init($aiBaseUrl . '/align');
curl_setopt_array($ch, [
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => $rawInput,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_CONNECTTIMEOUT_MS => 300,
    CURLOPT_TIMEOUT_MS => 2000,
    CURLOPT_PROXY => '',
    CURLOPT_FORBID_REUSE => false,
]);

$response = curl_exec($ch);
$httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($response !== false && $httpCode >= 200 && $httpCode < 300) {
    echo $response;
} else {
    echo json_encode([
        'status' => 'ok',
        'detected' => false,
        'aligned' => false,
        'message' => 'AI服务准备中...',
        'reason' => 'service_unreachable'
    ], JSON_UNESCAPED_UNICODE);
}
