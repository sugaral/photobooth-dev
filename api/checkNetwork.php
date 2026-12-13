<?php

/**
 * Local readiness badge.
 *
 * The old implementation probed www.baidu.com on every poll, which both
 * blocked the single PHP worker for up to two seconds and displayed "离线" on
 * a perfectly working local hotspot with no internet uplink. A kiosk only
 * cares whether its own services are up, so this endpoint is local-only.
 */

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

$aiPort = (int) (getenv('PHOTOBOOTH_AI_PORT') ?: 8001);
$aiReady = false;
$fp = @fsockopen('127.0.0.1', $aiPort, $errno, $errstr, 0.25);
if ($fp) {
    fclose($fp);
    $aiReady = true;
}

echo json_encode([
    'online' => true,
    'local' => true,
    'ai_ready' => $aiReady,
    'latency' => 0,
    'target' => 'local',
    'timestamp' => time(),
]);
exit();
