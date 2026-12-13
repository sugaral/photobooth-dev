<?php

require_once __DIR__ . '/../lib/boot.php';
require_once __DIR__ . '/auth.php';

use Photobooth\Utility\PathUtility;

if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $token = (string) ($_POST['csrf'] ?? '');
    if (!hash_equals((string) ($_SESSION['csrf'] ?? ''), $token)) {
        http_response_code(403);
        echo 'Invalid CSRF token';
        exit();
    }
    adminLogoutSession();
    header('Location: ' . PathUtility::getPublicPath('admin/login.php'));
    exit();
}

adminLogoutSession();
header('Location: ' . PathUtility::getPublicPath('admin/login.php'));
exit();
