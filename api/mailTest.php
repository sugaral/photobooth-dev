<?php

require_once __DIR__ . '/../admin/admin_boot.php';

use PHPMailer\PHPMailer\PHPMailer;

header('Content-Type: application/json; charset=utf-8');
checkCsrfOrFail($_POST);

$posted = $_POST['mail'] ?? [];
if (!is_array($posted)) {
    $posted = [];
}

$host = trim((string) ($posted['host'] ?? $config['mail']['host'] ?? ''));
$port = (int) ($posted['port'] ?? $config['mail']['port'] ?? 587);
$username = trim((string) ($posted['username'] ?? $config['mail']['username'] ?? ''));
$password = (string) ($posted['password'] ?? '');
if ($password === '') {
    $password = (string) ($config['mail']['password'] ?? '');
}
$secureRaw = $posted['secure'] ?? $config['mail']['secure'] ?? 'tls';
if ($secureRaw instanceof \BackedEnum) {
    $secureRaw = $secureRaw->value;
}
$secure = strtolower(trim((string) $secureRaw));
$fromAddress = trim((string) ($posted['fromAddress'] ?? $config['mail']['fromAddress'] ?? ''));
$fromName = trim((string) ($posted['fromName'] ?? $config['mail']['fromName'] ?? 'Photobooth'));
$testRecipient = trim((string) ($posted['test_recipient'] ?? $config['mail']['test_recipient'] ?? ''));

if ($testRecipient === '') {
    $testRecipient = $fromAddress !== '' ? $fromAddress : $username;
}
if ($host === '') {
    echo json_encode(['success' => false, 'message' => '请先填写 SMTP 服务器地址。'], JSON_UNESCAPED_UNICODE);
    exit();
}
if (!filter_var($testRecipient, FILTER_VALIDATE_EMAIL)) {
    echo json_encode(['success' => false, 'message' => '测试收件邮箱无效，请填写正确的邮箱地址。'], JSON_UNESCAPED_UNICODE);
    exit();
}
if (!filter_var($fromAddress, FILTER_VALIDATE_EMAIL)) {
    echo json_encode(['success' => false, 'message' => '发件邮箱无效，请填写正确的 From 地址。'], JSON_UNESCAPED_UNICODE);
    exit();
}
if ($username !== '' && $password === '') {
    echo json_encode(['success' => false, 'message' => '请先填写 SMTP 密码或授权码。'], JSON_UNESCAPED_UNICODE);
    exit();
}

function mailTestFriendlyError(string $raw): string
{
    $lower = strtolower($raw);
    if (strpos($lower, 'authenticate') !== false || strpos($lower, '535') !== false) {
        return 'SMTP 认证失败：QQ 邮箱必须使用“授权码”，并确认已开启 SMTP 服务。';
    }
    if (strpos($lower, 'connect') !== false || strpos($lower, 'getaddrinfo') !== false || strpos($lower, 'timed out') !== false) {
        return '无法连接 SMTP 服务器：请检查主机地址、端口和加密方式。';
    }
    if (strpos($lower, 'recipient') !== false || strpos($lower, '550') !== false) {
        return '收件地址被服务器拒绝，请检查测试收件邮箱。';
    }
    return '发送测试邮件失败，请检查 SMTP 主机、端口、账号和授权码。';
}

try {
    $mail = new PHPMailer();
    $mail->CharSet = 'UTF-8';
    $mail->isSMTP();
    $mail->Host = $host;
    $mail->Port = $port > 0 && $port < 65536 ? $port : 587;
    $mail->SMTPAuth = $username !== '';
    $mail->Username = $username;
    $mail->Password = $password;
    $mail->SMTPSecure = in_array($secure, ['ssl', 'tls'], true) ? $secure : '';
    $mail->SMTPAutoTLS = in_array($secure, ['ssl', 'tls'], true);
    $mail->Timeout = 15;
    $mail->SMTPDebug = 0;
    $mail->setFrom($fromAddress, $fromName !== '' ? $fromName : 'Photobooth');
    $mail->addAddress($testRecipient);
    $mail->Subject = 'Photobooth SMTP 测试';
    $mail->isHTML(false);
    $mail->Body = "这是一封来自 Photobooth 设置页的测试邮件。\n"
        . "时间: " . date('Y-m-d H:i:s') . "\n"
        . "SMTP: " . $host . ':' . $mail->Port . ' (' . ($secure !== '' ? $secure : '无加密') . ')';

    if (!$mail->send()) {
        echo json_encode([
            'success' => false,
            'message' => mailTestFriendlyError((string) $mail->ErrorInfo),
        ], JSON_UNESCAPED_UNICODE);
        exit();
    }

    echo json_encode([
        'success' => true,
        'message' => '测试邮件已发送到 ' . $testRecipient . '，请检查收件箱和垃圾邮件。',
    ], JSON_UNESCAPED_UNICODE);
} catch (\Throwable $error) {
    echo json_encode([
        'success' => false,
        'message' => mailTestFriendlyError($error->getMessage()),
    ], JSON_UNESCAPED_UNICODE);
}
