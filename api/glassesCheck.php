<?php

/** @var array $config */

require_once __DIR__ . '/../lib/boot.php';

use Photobooth\Enum\FolderEnum;
use Photobooth\Service\AiServiceLauncher;
use Photobooth\Service\LoggerService;
use Photobooth\Utility\PathUtility;

header('Content-Type: application/json; charset=utf-8');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['success' => false, 'has_glasses' => false, 'error' => 'Method Not Allowed']);
    exit;
}

checkCsrfOrFail($_POST);

if (isset($config['picture']['glasses_check']) && empty($config['picture']['glasses_check'])) {
    echo json_encode([
        'success' => true,
        'detected' => false,
        'has_glasses' => false,
        'reason' => 'disabled',
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$logger = LoggerService::getInstance()->getLogger('main');
$fileParam = basename((string)($_POST['file'] ?? ''));

$targetPath = null;
if ($fileParam !== '' && preg_match('/^[A-Za-z0-9._-]+$/', $fileParam)) {
    $candidates = [
        FolderEnum::TEMP->absolute() . DIRECTORY_SEPARATOR . $fileParam,
        FolderEnum::IMAGES->absolute() . DIRECTORY_SEPARATOR . $fileParam,
    ];
    foreach ($candidates as $cand) {
        if (is_file($cand) && @getimagesize($cand)) {
            $targetPath = $cand;
            break;
        }
    }
}

if (!$targetPath) {
    echo json_encode([
        'success' => true,
        'detected' => false,
        'has_glasses' => false,
        'reason' => 'file_not_found',
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

session_write_close();
@set_time_limit(30);

try {
    (new AiServiceLauncher())->ensureReady(30.0);
} catch (\Throwable $e) {
    $logger->warning('glassesCheck AiServiceLauncher note: ' . $e->getMessage());
}

$resultJson = null;
$aiBaseUrl = function_exists('photoboothAiServiceBaseUrl') ? photoboothAiServiceBaseUrl($config ?? null) : 'http://127.0.0.1:8001';
if (function_exists('curl_init')) {
    $ch = curl_init($aiBaseUrl . '/glasses');
    if ($ch) {
        $payload = json_encode(['input' => $targetPath], JSON_UNESCAPED_UNICODE);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT_MS, 1500);
        curl_setopt($ch, CURLOPT_TIMEOUT, 12);
        $resp = curl_exec($ch);
        $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if ($resp !== false && $httpCode === 200) {
            $decoded = json_decode($resp, true);
            if (is_array($decoded) && !empty($decoded['success'])) {
                $resultJson = $decoded;
            }
        }
    }
}

// Fallback to CLI Python execution if HTTP service is unavailable
if ($resultJson === null) {
    $root = PathUtility::getRootPath();
    $pyCandidates = [
        $root . DIRECTORY_SEPARATOR . '.venv-ai' . DIRECTORY_SEPARATOR . 'Scripts' . DIRECTORY_SEPARATOR . 'python.exe',
        $root . DIRECTORY_SEPARATOR . '.venv-ai' . DIRECTORY_SEPARATOR . 'bin' . DIRECTORY_SEPARATOR . 'python',
        'python',
    ];
    $pythonBin = 'python';
    foreach ($pyCandidates as $py) {
        if ($py === 'python' || is_file($py)) {
            $pythonBin = $py;
            break;
        }
    }
    $scriptPath = $root . DIRECTORY_SEPARATOR . 'bin' . DIRECTORY_SEPARATOR . 'beauty_core.py';
    if (is_file($scriptPath)) {
        $cmd = escapeshellarg($pythonBin) . ' ' . escapeshellarg($scriptPath) . ' --check-glasses -i ' . escapeshellarg($targetPath);
        $out = @shell_exec($cmd);
        if ($out) {
            $decoded = json_decode($out, true);
            if (is_array($decoded) && !empty($decoded['success'])) {
                $resultJson = $decoded;
            }
        }
    }
}

if ($resultJson === null) {
    echo json_encode([
        'success' => true,
        'detected' => false,
        'has_glasses' => false,
        'reason' => 'service_unavailable',
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

if (!empty($resultJson['has_glasses'])) {
    $resultJson['message'] = '请取下眼镜，重新开始拍摄';
}
echo json_encode($resultJson, JSON_UNESCAPED_UNICODE);
