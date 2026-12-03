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
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@500;700;900&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/fonts.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/framework.css')?>" />
    <?= $photoswipe && $config['gallery']['bottom_bar'] ? '<link rel="stylesheet" href="' . $assetService->getUrl('resources/css/photoswipe-bottom.css') . '"/>' : '' ?>
    <?= ThemeUtility::renderCustomUserStyle($config); ?>
    <?= is_file(PathUtility::getAbsolutePath('private/overrides.css')) ? '<link rel="stylesheet" href="' . $assetService->getUrl('private/overrides.css') . '"/>' : '' ?>
    <link rel="stylesheet" href="<?=$assetService->getUrl('private/editor-upgrade.css')?>" />
    <link rel="stylesheet" href="<?=$assetService->getUrl('resources/css/workshop.css')?>" />
    <?= ($uiOrientation === 'portrait' && is_file(PathUtility::getAbsolutePath('private/portrait.css'))) ? '<link rel="stylesheet" href="' . $assetService->getUrl('private/portrait.css') . '" />' : '' ?>
    <link rel="preconnect" href="https://fonts.font.im" crossorigin />
    <link rel="stylesheet" href="https://fonts.font.im/css?family=Pacifico|Caveat|Dancing+Script|Lobster|Sacramento|Great+Vibes|Allura|Alex+Brush|Cookie|Satisfy|Yellowtail|Parisienne|Courgette|Damion|Marck+Script|Righteous|Cinzel|Abril+Fatface|Playfair+Display|Fredericka+the+Great|Rye|Sancreek|Vast+Shadow|Bungee|Bungee+Shade|Faster+One|Monoton|Limelight|Megrim|Orbitron|Press+Start+2P|VT323|Audiowide|Russo+One|Black+Ops+One|Wallpoet|Share+Tech+Mono|Chakra+Petch|Sniglet|Comfortaa|Chewy|Patrick+Hand|Amatic+SC|Kalam|Permanent+Marker|Rock+Salt|Bangers|Boogaloo|Luckiest+Guy|Gloria+Hallelujah|Shadows+Into+Light|Gochi+Hand|Indie+Flower|Henny+Penny|Short+Stack&display=swap" />
    <script src="<?=$assetService->getUrl('node_modules/jquery/dist/jquery.min.js')?>"></script>
</head>
