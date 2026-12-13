<?php

use Photobooth\Service\AssetService;
use Photobooth\Utility\PathUtility;

$assetService = AssetService::getInstance();

?>
<!DOCTYPE html>
<html>
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0 user-scalable=no, viewport-fit=cover">
    <meta name="author" content="sugaral">
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="msapplication-TileColor" content="<?=$config['colors']['primary']?>">
    <meta name="theme-color" content="<?=$config['colors']['status_bar'] ?? '#000000'?>">
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />

    <title><?=$pageTitle ?></title>

    <!-- Favicon + Android/iPhone Icons -->
    <link rel="apple-touch-icon" sizes="180x180" href="<?=$assetService->getUrl('resources/img/apple-touch-icon.png')?>">
    <link rel="icon" type="image/png" sizes="32x32" href="<?=$assetService->getUrl('resources/img/favicon-32x32.png')?>">
    <link rel="icon" type="image/png" sizes="16x16" href="<?=$assetService->getUrl('resources/img/favicon-16x16.png')?>">
    <link rel="manifest" href="<?=$assetService->getUrl('resources/img/site.webmanifest')?>">
    <link rel="mask-icon" href="<?=$assetService->getUrl('resources/img/safari-pinned-tab.svg')?>" color="#5bbad5">

    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/@fortawesome/fontawesome-free/css/all.min.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/material-icons/iconfont/material-icons.css')?>">
    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/material-icons/css/material-icons.css')?>">
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/tailwind.admin.css')?>" />
    <?php if (is_file(PathUtility::getAbsolutePath('private/admin-tech.css'))): ?>
    <link rel="stylesheet" href="<?=$assetService->getUrl('private/admin-tech.css')?>" />
    <?php endif; ?>
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/admin-update.css')?>" />

    <!-- js -->
    <script type="text/javascript" src="<?=$assetService->getUrl('node_modules/jquery/dist/jquery.min.js')?>"></script>
    <style>
        :root {
            --brand-1: <?=$config['colors']['panel'];?>;
            --brand-2: <?=$config['colors']['primary_light'];?>;
        }
    </style>
    <script>
    (function () {
        function hideEnglishTooltips() {
            document.querySelectorAll('.tooltip').forEach(function (tip) {
                var text = (tip.textContent || '').trim();
                if (text && /[A-Za-z]/.test(text) && !/[\u4e00-\u9fff]/.test(text)) {
                    tip.style.display = 'none';
                }
            });
            // The admin's older help tooltips use native title attributes.
            // Remove English-only titles so no English help bubble can appear.
            document.querySelectorAll('[title]').forEach(function (el) {
                var title = (el.getAttribute('title') || '').trim();
                if (title && /[A-Za-z]/.test(title) && !/[\u4e00-\u9fff]/.test(title)) {
                    el.removeAttribute('title');
                }
            });
            // English hover-help bubbles inside setting-card headers.
            document.querySelectorAll('.adminSettingCard-header span.absolute').forEach(function (el) {
                var text = (el.textContent || '').trim();
                if (text && /[A-Za-z]/.test(text) && !/[\u4e00-\u9fff]/.test(text)) {
                    el.style.display = 'none';
                }
            });
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', function () {
                hideEnglishTooltips();
                new MutationObserver(hideEnglishTooltips).observe(document.body, { childList: true, subtree: true });
            });
        } else {
            hideEnglishTooltips();
            new MutationObserver(hideEnglishTooltips).observe(document.body, { childList: true, subtree: true });
        }
    })();
    </script>
</head>
<body class="w-full h-screen overflow-hidden fixed">
