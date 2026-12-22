<?php

use Photobooth\Service\AssetService;
use Photobooth\Utility\PathUtility;
use Photobooth\Utility\ThemeUtility;

$assetService = AssetService::getInstance();

include PathUtility::getAbsolutePath('template/components/main.defaults.php');

$uiOrientation = 'landscape';

?>
<!DOCTYPE html>
<html
    data-ui-theme="<?php echo $config['ui']['style'] ?? 'default'; ?>"
    data-ui-button="<?php echo $config['ui']['button'] ?? 'default'; ?>"
    data-ui-orientation="<?= $uiOrientation ?>"
>
<head>

    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <meta name="author" content="sugaral">
    <meta name="mobile-web-app-capable" content="yes" />
    <meta name="msapplication-TileColor" content="<?= $config['colors']['primary'] ?>">
    <meta name="theme-color" content="<?= $config['colors']['status_bar'] ?? '#000000' ?>">

    <title><?= $pageTitle ?></title>

    <!-- Favicon + Android/iPhone Icons -->
    <link rel="icon" type="image/svg+xml" href="<?=$assetService->getUrl('resources/img/hainnu-ai-emblem.svg')?>">
    <link rel="apple-touch-icon" sizes="180x180" href="<?=$assetService->getUrl('resources/img/apple-touch-icon.png')?>">
    <link rel="icon" type="image/png" sizes="32x32" href="<?=$assetService->getUrl('resources/img/favicon-32x32.png')?>">
    <link rel="icon" type="image/png" sizes="16x16" href="<?=$assetService->getUrl('resources/img/favicon-16x16.png')?>">
    <link rel="manifest" href="<?=$assetService->getUrl('resources/img/site.webmanifest')?>">
    <link rel="mask-icon" href="<?=$assetService->getUrl('resources/img/safari-pinned-tab.svg')?>" color="#5bbad5">

    <!-- Fullscreen Mode on old iOS-Devices when starting photobooth from homescreen -->
    <meta name="apple-mobile-web-app-capable" content="yes" />
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />

    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/normalize.css/normalize.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/@fortawesome/fontawesome-free/css/all.min.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/material-icons/iconfont/material-icons.css')?>">
    <link rel="stylesheet" href="<?=$assetService->getUrl('node_modules/material-icons/css/material-icons.css')?>">
    <?= $photoswipe ? '<link rel="stylesheet" href="' . $assetService->getUrl('node_modules/photoswipe/dist/photoswipe.css') . '" />' : ''?>
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/fonts.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/framework.css')?>" />
    <?= $photoswipe && $config['gallery']['bottom_bar'] ? '<link rel="stylesheet" href="' . $assetService->getUrl('resources/css/photoswipe-bottom.css') . '"/>' : '' ?>
    <?= ThemeUtility::renderCustomUserStyle($config); ?>
    <?= is_file(PathUtility::getAbsolutePath('private/overrides.css')) ? '<link rel="stylesheet" href="' . $assetService->getUrl('private/overrides.css') . '"/>' : '' ?>
    <link rel="stylesheet" href="<?=$assetService->getUrl('private/editor-upgrade.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/workshop.css')?>" />
    <?= ($uiOrientation === 'portrait' && is_file(PathUtility::getAbsolutePath('private/portrait.css'))) ? '<link rel="stylesheet" href="' . $assetService->getUrl('private/portrait.css') . '" />' : '' ?>
    <script src="<?=$assetService->getUrl('node_modules/jquery/dist/jquery.min.js')?>"></script>
    <style>
    /* Inline critical guard: never let a blank camera layer cover the start/admin entry. */
    body:not(.pb-camera-layer-visible) .preview,
    body:not(.pb-camera-layer-visible) #preview-container,
    body:not(.pb-camera-layer-visible) #preview--video-container {
        display: none !important;
    }
    </style>
    <script>
    (function () {
        function syncCameraLayer() {
            var active = document.querySelector('.stage--active');
            var studioActive = !!(active && active.classList.contains('stage--studio'));
            var loaderActive = !!(active && active.classList.contains('stage--loader'));
            var captureLoader = document.querySelector('#pbCaptureLoader');
            var processing = !!(loaderActive && captureLoader &&
                getComputedStyle(captureLoader).display !== 'none' &&
                !captureLoader.classList.contains('is-exiting'));
            // Once actual image processing starts, never flash the camera layer
            // again during the loader -> result transition. It is re-armed only
            // when the user enters the studio for the next shot.
            if (studioActive) {
                window.__pbCameraLocked = false;
            }
            if (processing) {
                window.__pbCameraLocked = true;
            }
            var cameraVisible = studioActive || (loaderActive && !processing && !window.__pbCameraLocked);
            if (document.body) {
                document.body.classList.toggle('pb-camera-layer-visible', cameraVisible);
            }
            var previews = document.querySelectorAll('.preview, #preview-container, #preview--video-container');
            for (var i = 0; i < previews.length; i++) {
                if (cameraVisible) {
                    if (previews[i].style.display === 'none') {
                        previews[i].style.removeProperty('display');
                    }
                } else if (previews[i].style.display !== 'none') {
                    previews[i].style.setProperty('display', 'none', 'important');
                }
            }
        }
        function initCameraLayer() {
            syncCameraLayer();
            if (document.body && window.MutationObserver) {
                var observer = new MutationObserver(syncCameraLayer);
                var stages = document.querySelectorAll('.stage');
                for (var s = 0; s < stages.length; s++) {
                    observer.observe(stages[s], { attributes: true, attributeFilter: ['class'] });
                }
                var captureLoader = document.querySelector('#pbCaptureLoader');
                if (captureLoader) {
                    observer.observe(captureLoader, { attributes: true, attributeFilter: ['class', 'style'] });
                }
            }
        }
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', initCameraLayer);
        } else {
            initCameraLayer();
        }
    })();
    </script>
    <link rel="stylesheet" href="<?= $assetService->getUrl('resources/css/showcase.css') ?>" />
    <link rel="stylesheet" href="<?= $assetService->getUrl('resources/css/dark-theme.css') ?>" />
</head>
