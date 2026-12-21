<?php

require_once __DIR__ . '/../admin/admin_boot.php';

use Photobooth\Service\LoggerService;
use Photobooth\Utility\PathUtility;

header('Content-Type: application/json; charset=utf-8');
checkCsrfOrFail($_POST);

$logger = LoggerService::getInstance()->getLogger('main');
$branch = '261221';
$script = PathUtility::getAbsolutePath('scripts/auto-update.ps1');
$linuxScript = PathUtility::getAbsolutePath('scripts/auto-update.sh');
$isWindows = stripos(PHP_OS_FAMILY, 'Windows') !== false;

if (($isWindows && !is_file($script)) || (!$isWindows && !is_file($linuxScript))) {
    echo json_encode(['success' => false, 'message' => '更新脚本不存在。'], JSON_UNESCAPED_UNICODE);
    exit();
}

if ($isWindows) {
    $command = 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '
        . escapeshellarg($script) . ' -Branch ' . escapeshellarg($branch);
} else {
    $command = 'bash ' . escapeshellarg($linuxScript) . ' ' . escapeshellarg($branch);
}

$descriptorSpec = [
    0 => ['pipe', 'r'],
    1 => ['pipe', 'w'],
    2 => ['pipe', 'w'],
];
$process = proc_open($command, $descriptorSpec, $pipes, PathUtility::getRootPath());
if (!is_resource($process)) {
    echo json_encode(['success' => false, 'message' => '无法启动更新进程。'], JSON_UNESCAPED_UNICODE);
    exit();
}

fclose($pipes[0]);
$stdout = stream_get_contents($pipes[1]);
$stderr = stream_get_contents($pipes[2]);
fclose($pipes[1]);
fclose($pipes[2]);
$exitCode = proc_close($process);
$output = trim($stdout . "\n" . $stderr);
$output = mb_substr($output, max(0, mb_strlen($output) - 4000), null, 'UTF-8');

// The detached PowerShell process can finish a fraction after its exit code.
usleep(350000);
clearstatcache(true);
$statusFile = dirname(__DIR__) . DIRECTORY_SEPARATOR . 'var' . DIRECTORY_SEPARATOR . 'run' . DIRECTORY_SEPARATOR . 'update-status.json';
$state = [];
if (is_file($statusFile)) {
    $rawState = (string) file_get_contents($statusFile);
    if (strncmp($rawState, "\xEF\xBB\xBF", 3) === 0) {
        $rawState = substr($rawState, 3);
    }
    $state = json_decode($rawState, true) ?: [];
}

$success = $exitCode === 0 && ($state['status'] ?? '') !== 'error';
$message = $state['message'] ?? ($success ? '更新完成。' : '更新失败，请查看 var/log/update.log。');
if (($state['status'] ?? '') === 'latest') {
    $success = true;
    $message = '当前已经是最新版本。';
}
if (!$success) {
    $rawMessage = strtolower($message);
    if (strpos($rawMessage, 'tls') !== false || strpos($rawMessage, 'connect') !== false || strpos($rawMessage, 'github') !== false) {
        $message = '更新失败：无法连接 GitHub，请检查网络或代理后重试。';
    } elseif (strpos($rawMessage, '本地修改') !== false || strpos($rawMessage, 'ff-only') !== false || strpos($rawMessage, 'dirty') !== false) {
        $message = '更新失败：本地有未提交修改，请先提交或清理后再更新。';
    } else {
        $message = '更新失败，请查看 var/log/update.log 获取详情。';
    }
}

$logger->info('Auto update result', ['success' => $success, 'exit' => $exitCode, 'branch' => $branch, 'state' => $state]);

echo json_encode([
    'success' => $success,
    'status' => $state['status'] ?? ($success ? 'success' : 'error'),
    'message' => $message,
    'commit' => $state['commit'] ?? '',
    'output' => $output,
], JSON_UNESCAPED_UNICODE);
exit();
