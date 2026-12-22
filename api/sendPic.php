<?php

/** @var array $config */

require_once __DIR__ . '/../lib/boot.php';

use Photobooth\Enum\FolderEnum;
use Photobooth\Service\DatabaseManagerService;
use Photobooth\Service\LanguageService;
use Photobooth\Service\LoggerService;
use Photobooth\Service\MailService;
use PHPMailer\PHPMailer\PHPMailer;

header('Content-Type: application/json');

$logger = LoggerService::getInstance()->getLogger('main');
$logger->debug(basename($_SERVER['PHP_SELF']));

checkCsrfOrFail($_POST);

// Simple per-session rate limiting to curb abuse (unauthenticated use)
$windowSeconds = 60; // 1 minute
$maxPerWindow  = 10; // max 10 requests per window
$now           = time();
if (!isset($_SESSION['sendpic']) || !is_array($_SESSION['sendpic'])) {
    $_SESSION['sendpic'] = ['count' => 0, 'window' => $now];
}
if (($now - ($_SESSION['sendpic']['window'] ?? 0)) > $windowSeconds) {
    $_SESSION['sendpic'] = ['count' => 0, 'window' => $now];
}
if (($_SESSION['sendpic']['count'] ?? 0) >= $maxPerWindow) {
    $data = [
        'success' => false,
        'error'   => 'Rate limit exceeded. Please wait a few minutes and try again.',
    ];
    $logger->info('message', $data);
    echo json_encode($data);
    exit();
}

// Validate email addresses (comma-separated)
if (empty($_POST['recipient'])) {
    $data = [
        'success' => false,
        'error' => 'E-Mail address is required',
    ];
    $logger->info('message', $data);
    echo json_encode($data);
    exit();
}

// Split the comma-separated email addresses
$recipients = array_filter(array_map('trim', explode(',', $_POST['recipient'])));
// enforce reasonable recipient cap
$recipients = array_slice($recipients, 0, 10);
$invalidEmails = [];

// Check each email address
foreach ($recipients as $recipient) {
    if (!PHPMailer::validateAddress($recipient)) {
        $invalidEmails[] = $recipient;
    }
}

if (!empty($invalidEmails)) {
    $data = [
        'success' => false,
        'error' => 'Invalid email addresses: ' . implode(', ', $invalidEmails),
    ];
    $logger->info('message', $data);
    echo json_encode($data);
    exit();
}

if ($config['mail']['send_all_later']) {
    $mailService = MailService::getInstance();
    if ($mailService->isAvailable()) {
        foreach ($recipients as $recipient) {
            try {
                $mailService->addRecipientToDatabase($recipient);
            } catch (\Throwable $error) {
                $logger->warning('Could not persist recipient: ' . $error->getMessage());
            }
        }
    }
    // Do not return a fake "saved" success: continue and actually send the
    // photo. The previous implementation queued nothing and no worker existed.
}

if (empty($_POST['image'])) {
    $data = [
        'success' => false,
        'error' => 'Image not defined',
    ];
    $logger->debug('message', $data);
    echo json_encode($data);
    exit();
}

$rawImagePath = (string) (parse_url((string) $_POST['image'], PHP_URL_PATH) ?: '');
$postImage = basename($rawImagePath);
if ($postImage === '' || str_starts_with($postImage, '.') || !preg_match('/^[A-Za-z0-9._-]+$/', $postImage)) {
    $data = [
        'success' => false,
        'error'   => 'Invalid image name',
    ];
    $logger->debug('message', $data);
    echo json_encode($data);
    exit();
}
$imagesDir = realpath(FolderEnum::IMAGES->absolute()) ?: FolderEnum::IMAGES->absolute();
$candidatePath = $imagesDir . DIRECTORY_SEPARATOR . $postImage;
$realImagePath = realpath($candidatePath);
$allowedExt = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'webm', 'mov'];
$ext = strtolower((string) pathinfo($postImage, PATHINFO_EXTENSION));
$isValidImageInDir = $realImagePath !== false
    && is_file($realImagePath)
    && str_starts_with($realImagePath, rtrim($imagesDir, DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR)
    && in_array($ext, $allowedExt, true);
if (!$isValidImageInDir) {
    $data = [
        'success' => false,
        'error' => '照片文件不存在，无法发送',
    ];
    $logger->info('message', array_merge($data, ['image' => $postImage]));
    echo json_encode($data);
    exit();
}

// Prepare the email subject and body content
$mailSubject = trim($config['mail']['subject']) !== ''
    ? $config['mail']['subject']
    : LanguageService::getInstance()->translate('mail:sendPicture:subject');

$mailText = trim($config['mail']['text']) !== ''
    ? $config['mail']['text']
    : LanguageService::getInstance()->translate('mail:sendPicture:text');

$path = FolderEnum::IMAGES->absolute() . DIRECTORY_SEPARATOR;

foreach ($recipients as $recipient) {
    // Create a new PHPMailer object for each recipient
    $mail = new PHPMailer();
    $mail->CharSet = 'UTF-8';
    $mail->setLanguage($config['ui']['language'], '../vendor/PHPMailer/language/');
    $mail->isSMTP();
    $mail->Host = $config['mail']['host'];
    $mail->SMTPAuth = true;
    $mail->SMTPDebug = 0;
    $mail->Username = $config['mail']['username'];
    $mail->Password = $config['mail']['password'];
    $mail->SMTPSecure = $config['mail']['secure'] instanceof \BackedEnum
        ? $config['mail']['secure']->value
        : (string) $config['mail']['secure'];
    $mail->Port = $config['mail']['port'];
    $mail->setFrom($config['mail']['fromAddress'], $config['mail']['fromName']);

    // Add the recipient to this email
    $mail->addAddress($recipient);

    // Email subject
    $mail->Subject = $mailSubject;

    // Email body content
    $mail->isHTML($config['mail']['is_html']);
    if ($config['mail']['is_html']) {
        if (isset($config['mail']['alt_text']) && empty($config['mail']['alt_text'])) {
            $mail->msgHTML($mailText);
        } else {
            $mail->Body = $mailText;
            $mail->AltBody = $config['mail']['alt_text'];
        }
    } else {
        $mail->Body = $mailText;
    }

    // Add attachment
    if (!$mail->addAttachment($realImagePath)) {
        $data = [
            'success' => false,
            'error' => '邮件附件读取失败，请联系店员',
        ];
        $logger->error('Mail attachment failed: ' . $realImagePath);
        echo json_encode($data);
        exit();
    }

    // Send the email
    if (!$mail->send()) {
        $data = [
            'success' => false,
            'error' => '邮件发送失败，请稍后重试或联系店员',
        ];
        $logger->error('Mail send failed for ' . $recipient . ': ' . $mail->ErrorInfo);
        echo json_encode($data);
        exit();
    }
}

// If all emails are sent successfully
$_SESSION['sendpic']['count']++;
echo json_encode(['success' => true]);
exit();
