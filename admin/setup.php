<?php

require_once __DIR__ . '/../lib/boot.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/auth_page.php';

use Photobooth\Utility\PathUtility;

if (adminAuthConfigured()) {
    header('Location: ' . PathUtility::getPublicPath('admin/login.php'));
    exit();
}

$isLoopback = function_exists('photoboothIsLoopbackRequest') ? photoboothIsLoopbackRequest() : in_array((string) ($_SERVER['REMOTE_ADDR'] ?? ''), ['127.0.0.1', '::1'], true);
if (!$isLoopback) {
    http_response_code(403);
    echo '首次设置必须在拍照机本机完成。';
    exit();
}

$error = '';
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $token = (string) ($_POST['csrf'] ?? '');
    if (!hash_equals((string) ($_SESSION['csrf'] ?? ''), $token)) {
        $error = '页面已过期，请重新提交。';
    } else {
        $password = (string) ($_POST['password'] ?? '');
        $confirm = (string) ($_POST['confirm'] ?? '');
        if (strlen($password) < 6) {
            $error = '密码至少需要 6 个字符。';
        } elseif ($password !== $confirm) {
            $error = '两次输入的密码不一致。';
        } elseif (!adminAuthSaveHash(password_hash($password, PASSWORD_DEFAULT))) {
            $error = '无法保存管理员密码，请检查 var/ 目录权限。';
        } else {
            adminLoginSession();
            header('Location: ' . PathUtility::getPublicPath('admin/'));
            exit();
        }
    }
}

$form = '<form method="post" action="' . htmlspecialchars(PathUtility::getPublicPath('admin/setup.php'), ENT_QUOTES, 'UTF-8') . '" autocomplete="off">'
    . '<input type="hidden" name="csrf" value="' . htmlspecialchars((string) ($_SESSION['csrf'] ?? ''), ENT_QUOTES, 'UTF-8') . '">'
    . '<label for="setupPassword">设置管理员密码</label>'
    . '<input type="password" id="setupPassword" name="password" value="" readonly data-pb-keyboard="password" data-pb-title="设置管理员密码" aria-label="设置管理员密码">'
    . '<label for="setupConfirm">再次输入</label>'
    . '<input type="password" id="setupConfirm" name="confirm" value="" readonly data-pb-keyboard="password" data-pb-title="再次输入密码" aria-label="再次输入密码">'
    . '<div class="actions"><button type="submit">保存并进入后台</button></div>'
    . '<div class="hint">这是首次进入，请设置一个至少 6 位的管理员密码。密码只保存哈希，不会明文写入配置。</div>'
    . '</form>';

renderAdminAuthPage('首次设置管理员密码', '后台与顾客共用触屏，设置密码后只有管理员能修改配置或删除照片。', $form, $error);
