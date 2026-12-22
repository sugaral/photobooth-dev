<?php

/**
 * Shared, dependency-free shell for the admin login/setup pages.
 * It deliberately does not include the admin navigation or any panel data.
 */

use Photobooth\Utility\PathUtility;

if (!function_exists('renderAdminAuthPage')) {
    function renderAdminAuthPage(string $title, string $subtitle, string $formHtml, string $error = '', string $notice = ''): void
    {
        $keyboard = PathUtility::getPublicPath('resources/js/onscreen-keyboard.js');
        $home = PathUtility::getPublicPath('');
        header('Content-Type: text/html; charset=utf-8');
        header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
        ?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title><?= htmlspecialchars($title, ENT_QUOTES, 'UTF-8') ?> - 智能照相亭</title>
<style>
    :root{color-scheme:dark}
    *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:22px;background:radial-gradient(ellipse at 80% 0%,#1d3653 0%,transparent 57%),linear-gradient(145deg,#071422,#0b1b32 55%,#091422);color:#edf8ff;font-family:"Microsoft YaHei","PingFang SC",sans-serif}
    .auth-card{width:100%;max-width:460px;background:rgba(14,32,56,0.95);border:1px solid rgba(166,206,238,0.24);box-shadow:0 24px 64px rgba(0,0,0,0.58);border-radius:20px;padding:28px 24px}
    .auth-brand{display:inline-block;background:#6df9dc;color:#061927;border-radius:999px;padding:6px 14px;font-weight:800;font-size:13px;letter-spacing:1px}
    h1{font-size:24px;margin:18px 0 6px;color:#edf8ff}
    p.sub{margin:0 0 18px;color:#a7c2de;font-size:14px;line-height:1.6}
    label{display:block;font-size:13px;font-weight:700;margin:14px 0 6px;color:#edf8ff}
    input[type=password],input[type=text]{width:100%;height:52px;border:1px solid rgba(166,206,238,0.3);border-radius:12px;padding:0 14px;font-size:18px;letter-spacing:2px;background:#071422;color:#edf8ff}
    input[type=password]:focus,input[type=text]:focus{outline:none;border-color:#6df9dc;box-shadow:0 0 0 3px rgba(109,249,220,0.16)}
    input[readonly]{cursor:pointer}
    .actions{display:flex;gap:10px;margin-top:20px}
    button,.button{flex:1;height:50px;border:1px solid rgba(147,197,253,0.6);border-radius:12px;background:linear-gradient(135deg,#2563eb,#38bdf8);font-weight:800;font-size:16px;cursor:pointer;box-shadow:0 10px 26px rgba(37,99,235,0.32);color:#ffffff;text-decoration:none;display:flex;align-items:center;justify-content:center}
    button:active,.button:active{transform:translateY(1px)}
    button.secondary{background:#142a48;border-color:rgba(166,206,238,0.26);color:#edf8ff;box-shadow:none}
    .msg{margin-top:16px;padding:10px 12px;border-radius:10px;border:1px solid transparent;font-size:13px;line-height:1.6;display:none}
    .msg.is-error{display:block;background:rgba(239,68,68,0.18);border-color:rgba(248,113,113,0.45);color:#fca5a5}
    .msg.is-notice{display:block;background:rgba(16,185,129,0.18);border-color:rgba(52,211,153,0.45);color:#6ee7b7}
    .hint{font-size:12px;color:#9db7d4;margin-top:10px;line-height:1.6}
    .top-link{display:inline-block;margin-top:18px;color:#9db7d4;font-size:13px;text-decoration:none}
    .top-link:hover{color:#6df9dc}
</style>
</head>
<body>
<div class="auth-card">
    <div class="auth-brand">智能照相亭</div>
    <h1><?= htmlspecialchars($title, ENT_QUOTES, 'UTF-8') ?></h1>
    <p class="sub"><?= htmlspecialchars($subtitle, ENT_QUOTES, 'UTF-8') ?></p>
    <?php if ($error !== ''): ?><div class="msg is-error"><?= htmlspecialchars($error, ENT_QUOTES, 'UTF-8') ?></div><?php endif; ?>
    <?php if ($notice !== ''): ?><div class="msg is-notice"><?= htmlspecialchars($notice, ENT_QUOTES, 'UTF-8') ?></div><?php endif; ?>
    <?= $formHtml ?>
    <a class="top-link" href="<?= htmlspecialchars($home, ENT_QUOTES, 'UTF-8') ?>">← 返回拍照机首页</a>
</div>
<script src="<?= htmlspecialchars($keyboard, ENT_QUOTES, 'UTF-8') ?>"></script>
</body>
</html>
        <?php
    }
}
