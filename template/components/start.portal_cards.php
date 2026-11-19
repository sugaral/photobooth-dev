<?php

declare(strict_types=1);

/**
 * Reusable Data-Driven Main Portal Entry Cards Component.
 * Renders the active shooting entry portals with unified visual hierarchy,
 * stretched single-button accessibility (no nested interactive controls),
 * and adaptive grid column counts.
 */

$portalCards = [
    [
        'id' => 'cardModeDirectShoot',
        'buttonId' => 'btnDirectShootStart',
        'mode' => 'shoot',
        'theme' => 'shoot',
        'featured' => true,
        'enabled' => true,
        'badgeIcon' => 'fa-bolt',
        'badgeText' => '推荐 · 即拍即出',
        'icon' => 'fa-camera',
        'title' => '拍摄',
        'subtitle' => '纯净直拍 · 实时六维微调美颜 · 拍后自由抠图换景',
        'previewType' => 'camera',
        'pills' => [
            ['icon' => 'fa-wand-magic-sparkles', 'text' => '六维美颜'],
            ['icon' => 'fa-scissors', 'text' => '智能抠图'],
            ['icon' => 'fa-sliders', 'text' => '质感滤镜'],
        ],
        'ctaIcon' => 'fa-camera',
        'ctaText' => '即刻开拍',
        'ctaTitle' => '进入纯净单拍工作台',
    ],
    [
        'id' => 'cardModeAi',
        'buttonId' => 'btnEnterAiMode',
        'mode' => 'ai_swap',
        'theme' => 'ai',
        'featured' => false,
        'enabled' => true,
        'badgeIcon' => 'fa-microchip',
        'badgeText' => '硬件加速',
        'icon' => 'fa-masks-theater',
        'title' => 'AI 魔法变身照',
        'subtitle' => '精选多风格写真模板 · 正面采集融合本人五官特征',
        'previewType' => 'showcase',
        'templates' => array_slice($availableAiTemplates ?? [], 0, 3),
        'pills' => [
            ['icon' => 'fa-shirt', 'text' => '写真风格'],
            ['icon' => 'fa-robot', 'text' => '自选模板'],
            ['icon' => 'fa-bolt-lightning', 'text' => '保留五官'],
        ],
        'ctaIcon' => 'fa-wand-magic-sparkles',
        'ctaText' => '挑模板变身',
        'ctaTitle' => '选择 AI 变身写真模板',
    ],
    [
        'id' => 'cardModeWorkshop',
        'buttonId' => 'btnWorkshopStart',
        'mode' => 'workshop',
        'theme' => 'workshop',
        'featured' => false,
        'enabled' => empty($config['ui']['selfie_mode']),
        'badgeIcon' => 'fa-layer-group',
        'badgeText' => '拼图连拍',
        'icon' => 'fa-table-cells-large',
        'title' => '创意工坊',
        'subtitle' => '四宫格与人生四格 · 自动倒数连拍组合出片',
        'previewType' => 'collage',
        'pills' => [
            ['icon' => 'fa-table-cells', 'text' => '四宫格'],
            ['icon' => 'fa-grip-vertical', 'text' => '四连拍'],
            ['icon' => 'fa-shapes', 'text' => '自由排版'],
        ],
        'ctaIcon' => 'fa-table-cells-large',
        'ctaText' => '挑模板，开始拍',
        'ctaTitle' => '进入创意工坊选择拼图模板',
    ],
];

$visiblePortalCards = array_values(array_filter($portalCards, static fn (array $card): bool => !empty($card['enabled'])));
$portalCount = count($visiblePortalCards);
?>
<div class="portal-grid" data-portal-count="<?= $portalCount ?>">
    <?php foreach ($visiblePortalCards as $card):
        $cardId = htmlspecialchars($card['id'], ENT_QUOTES, 'UTF-8');
        $buttonId = htmlspecialchars($card['buttonId'], ENT_QUOTES, 'UTF-8');
        $headingId = $cardId . 'Heading';
        $subId = $cardId . 'Sub';
        $themeClass = 'portal-card--' . htmlspecialchars($card['theme'], ENT_QUOTES, 'UTF-8');
        $featuredClass = !empty($card['featured']) ? ' portal-card--featured' : '';
    ?>
    <article
        class="portal-card <?= $themeClass ?><?= $featuredClass ?>"
        id="<?= $cardId ?>"
        data-portal-mode="<?= htmlspecialchars($card['mode'], ENT_QUOTES, 'UTF-8') ?>"
    >
        <div class="portal-card__top">
            <div class="portal-card__icon" aria-hidden="true">
                <i class="fa <?= htmlspecialchars($card['icon'], ENT_QUOTES, 'UTF-8') ?>"></i>
            </div>
            <span class="portal-card__badge">
                <i class="fa <?= htmlspecialchars($card['badgeIcon'], ENT_QUOTES, 'UTF-8') ?>" aria-hidden="true"></i>
                <span><?= htmlspecialchars($card['badgeText'], ENT_QUOTES, 'UTF-8') ?></span>
            </span>
        </div>

        <div class="portal-card__header">
            <h3 class="portal-card__title" id="<?= $headingId ?>">
                <?= htmlspecialchars($card['title'], ENT_QUOTES, 'UTF-8') ?>
            </h3>
            <p class="portal-card__subtitle" id="<?= $subId ?>">
                <?= htmlspecialchars($card['subtitle'], ENT_QUOTES, 'UTF-8') ?>
            </p>
        </div>

        <div class="portal-card__visual" aria-hidden="true">
            <?php if ($card['previewType'] === 'camera'): ?>
                <div class="portal-preview portal-preview--camera">
                    <div class="portal-cam-frame">
                        <span class="portal-cam-grid portal-cam-grid--h"></span>
                        <span class="portal-cam-grid portal-cam-grid--v"></span>
                        <div class="portal-cam-portrait">
                            <span class="portal-cam-head"></span>
                            <span class="portal-cam-shoulders"></span>
                        </div>
                        <span class="portal-cam-chip">
                            <i class="fa fa-circle-dot"></i> LIVE BEAUTY · AI MATTE
                        </span>
                    </div>
                </div>
            <?php elseif ($card['previewType'] === 'showcase'): ?>
                <div class="portal-preview portal-preview--showcase">
                    <?php if (!empty($card['templates'])): ?>
                        <?php foreach ($card['templates'] as $tpl): ?>
                        <div class="portal-showcase-tile">
                            <img
                                src="<?= htmlspecialchars($tpl['thumb'], ENT_QUOTES, 'UTF-8') ?>"
                                alt="<?= htmlspecialchars($tpl['title'] ?? '', ENT_QUOTES, 'UTF-8') ?>"
                                loading="eager"
                            />
                            <span class="portal-showcase-tag">
                                <?= htmlspecialchars($tpl['tag'] ?? '精选写真', ENT_QUOTES, 'UTF-8') ?>
                            </span>
                        </div>
                        <?php endforeach; ?>
                    <?php else: ?>
                        <div class="portal-showcase-empty">多款风格模板已就绪</div>
                    <?php endif; ?>
                </div>
            <?php elseif ($card['previewType'] === 'collage'): ?>
                <div class="portal-preview portal-preview--collage">
                    <div class="portal-collage-sheet portal-collage-sheet--grid">
                        <span class="portal-collage-cell"><i>01</i></span>
                        <span class="portal-collage-cell"><i>02</i></span>
                        <span class="portal-collage-cell"><i>03</i></span>
                        <span class="portal-collage-cell"><i>04</i></span>
                    </div>
                    <div class="portal-collage-sheet portal-collage-sheet--strip">
                        <span class="portal-strip-slot"></span>
                        <span class="portal-strip-slot"></span>
                        <span class="portal-strip-slot"></span>
                    </div>
                </div>
            <?php endif; ?>
        </div>

        <div class="portal-card__pills" aria-hidden="true">
            <?php foreach ($card['pills'] as $pill): ?>
            <span class="portal-pill">
                <i class="fa <?= htmlspecialchars($pill['icon'], ENT_QUOTES, 'UTF-8') ?>"></i>
                <span><?= htmlspecialchars($pill['text'], ENT_QUOTES, 'UTF-8') ?></span>
            </span>
            <?php endforeach; ?>
        </div>

        <div class="portal-card__footer">
            <button
                type="button"
                class="portal-card__cta rotaryfocus"
                id="<?= $buttonId ?>"
                title="<?= htmlspecialchars($card['ctaTitle'], ENT_QUOTES, 'UTF-8') ?>"
                aria-label="<?= htmlspecialchars($card['title'] . ' - ' . $card['ctaText'], ENT_QUOTES, 'UTF-8') ?>"
                aria-describedby="<?= $subId ?>"
            >
                <i class="fa <?= htmlspecialchars($card['ctaIcon'], ENT_QUOTES, 'UTF-8') ?>" aria-hidden="true"></i>
                <span><?= htmlspecialchars($card['ctaText'], ENT_QUOTES, 'UTF-8') ?></span>
                <i class="fa fa-arrow-right portal-card__cta-arrow" aria-hidden="true"></i>
            </button>
        </div>
    </article>
    <?php endforeach; ?>
</div>
