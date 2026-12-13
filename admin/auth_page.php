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
    *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
    body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:22px;background:#FFFDF5;color:#1a1a1a;font-family:"Microsoft YaHei","PingFang SC",sans-serif}
    .auth-card{width:100%;max-width:460px;background:#fff;border:3px solid #1a1a1a;box-shadow:8px 8px 0 #1a1a1a;border-radius:18px;padding:26px 22px}
    .auth-brand{display:inline-block;background:#FFD93D;border:2.5px solid #1a1a1a;box-shadow:4px 4px 0 #1a1a1a;padding:7px 14px;font-weight:900;letter-spacing:1px;transform:rotate(-1.5deg)}
    h1{font-size:24px;margin:20px 0 6px}
    p.sub{margin:0 0 18px;color:#666;font-size:14px;line-height:1.6}
    label{display:block;font-size:13px;font-weight:800;margin:14px 0 6px}
    input[type=password],input[type=text]{width:100%;height:54px;border:2.5px solid #1a1a1a;border-radius:12px;padding:0 14px;font-size:20px;letter-spacing:2px;background:#fffdf5;color:#1a1a1a}
    input[readonly]{cursor:pointer}
    .actions{display:flex;gap:10px;margin-top:20px}
    button,.button{flex:1;height:54px;border:2.5px solid #1a1a1a;border-radius:12px;background:#FFD93D;font-weight:900;font-size:16px;cursor:pointer;box-shadow:4px 4px 0 #1a1a1a;color:#1a1a1a;text-decoration:none;display:flex;align-items:center;justify-content:center}
    button:active,.button:active{transform:translate(2px,2px);box-shadow:2px 2px 0 #1a1a1a}
    button.secondary{background:#fff}
    .msg{margin-top:16px;padding:10px 12px;border:2px dashed #1a1a1a;font-size:13px;line-height:1.6;display:none}
    .msg.is-error{display:block;background:#ffe3e3;color:#8b1111}
    .msg.is-notice{display:block;background:#e8f7e8;color:#155c15}
    .hint{font-size:12px;color:#666;margin-top:10px;line-height:1.6}
    .top-link{display:inline-block;margin-top:18px;color:#555;font-size:13px}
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
