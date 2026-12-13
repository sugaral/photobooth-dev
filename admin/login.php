<?php

require_once __DIR__ . '/../lib/boot.php';
require_once __DIR__ . '/auth.php';
require_once __DIR__ . '/auth_page.php';

use Photobooth\Utility\PathUtility;

if (!empty($config['protect']['admin']) && adminIsAuthenticated()) {
    header('Location: ' . PathUtility::getPublicPath('admin/'));
    exit();
}

if (!adminAuthConfigured()) {
    header('Location: ' . PathUtility::getPublicPath('admin/setup.php'));
    exit();
}

$error = '';
$redirect = (string) ($_GET['redirect'] ?? $_POST['redirect'] ?? '');
if ($redirect !== '' && (!str_starts_with($redirect, '/') || str_starts_with($redirect, '//'))) {
    $redirect = '';
}
if (adminLoginLockedSeconds() > 0) {
    $error = '尝试次数过多，请 ' . adminLoginLockedSeconds() . ' 秒后再试。';
}

if ($_SERVER['REQUEST_METHOD'] === 'POST' && $error === '') {
    $token = (string) ($_POST['csrf'] ?? '');
    if (!hash_equals((string) ($_SESSION['csrf'] ?? ''), $token)) {
        $error = '页面已过期，请重新提交。';
    } else {
        $password = (string) ($_POST['password'] ?? '');
        if (password_verify($password, adminAuthReadHash())) {
            adminLoginSession();
            header('Location: ' . ($redirect !== '' ? $redirect : PathUtility::getPublicPath('admin/')));
            exit();
        }
        adminRegisterFailedLogin();
        $error = '密码不正确。';
    }
}

$action = PathUtility::getPublicPath('admin/login.php');
if ($redirect !== '') {
    $action .= '?redirect=' . rawurlencode($redirect);
}

$form = '<form method="post" action="' . htmlspecialchars($action, ENT_QUOTES, 'UTF-8') . '" autocomplete="off">'
    . '<input type="hidden" name="csrf" value="' . htmlspecialchars((string) ($_SESSION['csrf'] ?? ''), ENT_QUOTES, 'UTF-8') . '">'
    . '<input type="hidden" name="redirect" value="' . htmlspecialchars($redirect, ENT_QUOTES, 'UTF-8') . '">'
    . '<label for="adminPassword">管理员密码</label>'
    . '<input type="password" id="adminPassword" name="password" value="" readonly data-pb-keyboard="password" data-pb-title="管理员密码" aria-label="管理员密码">'
    . '<div class="actions"><button type="submit">进入管理后台</button></div>'
    . '<div class="hint">触摸密码框可用屏幕键盘输入。密码连续输错 5 次会锁定 60 秒。</div>'
    . '</form>';

renderAdminAuthPage('管理员登录', '管理后台与拍照机共用同一台设备，请先验证管理员身份。', $form, $error);
