<?php

declare(strict_types=1);

/**
 * Reusable Data-Driven Main Portal Entry Cards Component.
 * Renders the active shooting entry portals with unified visual hierarchy,
 * stretched single-button accessibility (no nested interactive controls),
 * and adaptive grid column counts.
 */

$pictureEnabled = !isset($config['picture']['enabled']) || !empty($config['picture']['enabled']);
$collageEnabled = !isset($config['collage']['enabled']) || !empty($config['collage']['enabled']);

$portalCards = [
    ['id'=>'cardModeDirectShoot', 'buttonId'=>'btnDirectShootStart', 'mode'=>'shoot', 'theme'=>'shoot',
     'enabled'=>$pictureEnabled, 'title'=>'人像拍摄', 'subtitle'=>'实时美颜 · 自由换景', 'asset'=>'demo/showcase-shoot.jpg', 'icon'=>'camera', 'action'=>'开始拍摄'],
    ['id'=>'cardModeAi', 'buttonId'=>'btnEnterAiMode', 'mode'=>'ai_swap', 'theme'=>'ai',
     'enabled'=>$pictureEnabled, 'title'=>'AI 写真', 'subtitle'=>'选择造型 · 生成个人写真', 'asset'=>'templates_ai/woman/07_cyber_girl_01.jpg', 'icon'=>'wand-magic-sparkles', 'action'=>'挑选造型'],
    ['id'=>'cardModeWorkshop', 'buttonId'=>'btnWorkshopStart', 'mode'=>'workshop', 'theme'=>'workshop',
     'enabled'=>empty($config['ui']['selfie_mode']) && $collageEnabled, 'title'=>'创意工坊', 'subtitle'=>'好友连拍 · 个性拼贴', 'asset'=>'demo/showcase-duo.jpg', 'icon'=>'layer-group', 'action'=>'选择版式'],
];
$visiblePortalCards = array_values(array_filter($portalCards, static fn($c) => $c['enabled']));
?>
<div class="lens-modes" style="--lens-count: <?= max(1, count($visiblePortalCards)) ?>;">
<?php foreach ($visiblePortalCards as $i => $card): ?>
    <article class="lens-mode lens-<?= $card['theme'] ?>" id="<?= $card['id'] ?>" data-portal-mode="<?= $card['mode'] ?>">
        <img class="lens-cover" src="<?= $assetService->getUrl('resources/img/' . $card['asset']) ?>" alt="" fetchpriority="high">
        <div class="lens-scan" aria-hidden="true"></div>
        <div class="lens-index"><i class="fa fa-<?= $card['icon'] ?>"></i><span>0<?= $i + 1 ?></span></div>
        <div class="lens-copy">
            <h2><?= $card['title'] ?></h2>
            <p><?= $card['subtitle'] ?></p>
            <button type="button" class="lens-go rotaryfocus" id="<?= $card['buttonId'] ?>">
              <?= $card['action'] ?><i class="fa fa-arrow-right" aria-hidden="true"></i>
            </button>
        </div>
    </article>
<?php endforeach; ?>
</div>
