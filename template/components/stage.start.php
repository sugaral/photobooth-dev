<?php
use Photobooth\Service\AssetService;
use Photobooth\Utility\PathUtility;
use Photobooth\Utility\StartpageTextPosition;

$assetService = AssetService::getInstance();
$availableAiTemplates = (new \Photobooth\Service\AiTemplateCatalogService())->all();

$startpageTextPosition = StartpageTextPosition::resolve(
    $config['ui']['startpage_text_position'] ?? null,
    $config['logo']['position'] ?? null,
    $config['logo']['enabled'] ?? null
);
?>
<!-- Start Page -->
<div class="stage stage--start rotarygroup lens-home" data-stage="start">
    <!-- Flat Design Poster Background Shapes -->
    <div class="flat-background-decorations" aria-hidden="true">
        <div class="flat-shape flat-shape--circle-1"></div>
        <div class="flat-shape flat-shape--square-1"></div>
        <div class="flat-shape flat-shape--circle-2"></div>
    </div>
    <div class="start-tech-grid" aria-hidden="true"></div>
    <div class="start-tech-layer" aria-hidden="true">
        <span class="tech-orb tech-orb--one"></span>
        <span class="tech-orb tech-orb--two"></span>
        <span class="tech-orbit tech-orbit--one"></span>
        <span class="tech-orbit tech-orbit--two"></span>
        <span class="tech-scanline"></span>
        <svg class="tech-network tech-network--left" viewBox="0 0 220 520" fill="none">
            <path d="M12 92L58 92L92 126L92 210L140 258L140 320L196 372" stroke="currentColor" stroke-width="1"/>
            <path d="M12 300L54 300L84 270L84 190L128 146L128 76L188 22" stroke="currentColor" stroke-width="1"/>
            <path d="M32 438L80 438L112 406L112 344L164 292L164 230L206 188" stroke="currentColor" stroke-width="1"/>
            <circle cx="58" cy="92" r="3"/><circle cx="92" cy="210" r="3"/><circle cx="140" cy="258" r="3"/><circle cx="128" cy="146" r="3"/><circle cx="84" cy="270" r="3"/><circle cx="112" cy="344" r="3"/><circle cx="164" cy="292" r="3"/>
        </svg>
        <svg class="tech-network tech-network--right" viewBox="0 0 220 520" fill="none">
            <path d="M208 82L164 82L128 118L128 198L82 244L82 318L28 368" stroke="currentColor" stroke-width="1"/>
            <path d="M208 302L166 302L136 272L136 188L92 144L92 72L28 18" stroke="currentColor" stroke-width="1"/>
            <path d="M188 440L140 440L108 408L108 346L56 294L56 232L14 190" stroke="currentColor" stroke-width="1"/>
            <circle cx="164" cy="82" r="3"/><circle cx="128" cy="198" r="3"/><circle cx="82" cy="244" r="3"/><circle cx="136" cy="272" r="3"/><circle cx="92" cy="144" r="3"/><circle cx="108" cy="346" r="3"/><circle cx="56" cy="294" r="3"/>
        </svg>

        <!-- Rich holographic HUD layer -->

        <div class="tech-radar tech-radar--left">
            <span class="tech-radar__ring tech-radar__ring--outer"></span>
            <span class="tech-radar__ring tech-radar__ring--inner"></span>
            <span class="tech-radar__cross tech-radar__cross--h"></span>
            <span class="tech-radar__cross tech-radar__cross--v"></span>
            <span class="tech-radar__sweep"></span>
            <span class="tech-radar__core"></span>
        </div>
        <div class="tech-radar tech-radar--right">
            <span class="tech-radar__ring tech-radar__ring--outer"></span>
            <span class="tech-radar__ring tech-radar__ring--inner"></span>
            <span class="tech-radar__cross tech-radar__cross--h"></span>
            <span class="tech-radar__cross tech-radar__cross--v"></span>
            <span class="tech-radar__sweep"></span>
            <span class="tech-radar__core"></span>
        </div>

        <div class="tech-particles">
            <?php for ($i = 0; $i < 18; $i++): ?>
                <i style="--px:<?= (($i * 37 + 11) % 96) ?>%;--py:<?= (($i * 53 + 7) % 88) ?>%;--delay:-<?= ($i % 9) ?>.<?= $i % 10 ?>s;--size:<?= 2 + ($i % 3) ?>px;--dur:<?= 8 + ($i % 7) ?>s"></i>
            <?php endfor; ?>
        </div>

        <svg class="tech-waveform" viewBox="0 0 800 80" fill="none" preserveAspectRatio="none">
            <path d="M0 40H70L92 18L114 62L136 30L158 50L180 40H300L322 24L344 58L366 34L388 48L410 40H540L562 14L584 66L606 28L628 52L650 40H800" stroke="currentColor" stroke-width="1.5"/>
            <path d="M0 56H120L142 46L164 66L186 52H360L382 44L404 62L426 50H620L642 40L664 64L686 48H800" stroke="currentColor" stroke-width="1" opacity=".45"/>
        </svg>
    </div>

    <!-- Flat Top Bar -->
    <header class="flat-header">
        <div class="flat-brand">
            <div class="flat-logo-box flat-logo-box--image">
                <img src="<?= $assetService->getUrl('resources/img/hainnu-ai-emblem.svg') ?>" alt="海南师范大学校徽">
            </div>
            <div class="flat-brand-text">
                <span class="flat-title"><?= htmlspecialchars(!empty($config['start_screen']['title']) ? $config['start_screen']['title'] : 'PHOTOBOOTH') ?></span>
                <span class="flat-meta">
                    <span class="flat-school">海南师范大学</span>
                    <span class="flat-status is-online" id="networkStatusBadge" title="本机拍照服务正常">
                        <span class="flat-status-dot is-online" id="networkStatusDot"></span>
                        <span id="networkStatusText">就绪</span>
                    </span>
                </span>
            </div>
        </div>
        <div class="flat-widgets">
            <?php if (!empty($config['screensaver']['enabled'])): ?>
            <button type="button" id="btnEnterStandby" class="flat-settings-btn rotaryfocus" title="立即进入待机屏保">
                <i class="fa fa-moon" aria-hidden="true"></i>
                <span>进入待机</span>
            </button>
            <?php endif; ?>
            <div class="flat-clock" id="modernAppClock">
                <i class="fa fa-clock"></i>
                <span class="clock-time">--:--</span>
            </div>
        </div>
    </header>

    <div class="lens-aurora" aria-hidden="true"><i></i><i></i></div>
    <?php include PathUtility::getAbsolutePath('template/components/start.logo.php'); ?>
    <div class="stage-inner">
        <?php if ($config['event']['enabled'] || $config['start_screen']['title_visible'] || $config['start_screen']['subtitle_visible']): ?>
            <div class="stage-start__text stage-start__text--<?= $startpageTextPosition ?>">
                <div class="names<?= ($config['ui']['decore_lines']) ? ' names--decoration' : '' ?>">
                    <div class="names-inner">
                        <?php if ($config['event']['enabled']): ?>
                            <h1 class="event-text">
                                <?= $config['event']['textLeft'] ?>
                                <i class="fa <?= $config['event']['symbol'] ?>" aria-hidden="true"></i>
                                <?= $config['event']['textRight'] ?>
                            </h1>
                        <?php endif; ?>
                        <?php if ($config['start_screen']['title_visible']): ?>
                        <h1 class="start-text"><?= $config['start_screen']['title'] ?></h1>
                        <?php endif; ?>
                        <?php if ($config['start_screen']['subtitle_visible']): ?>
                        <h2 class="start-text"><?= $config['start_screen']['subtitle'] ?></h2>
                        <?php endif; ?>
                    </div>
                </div>
            </div>
        <?php endif; ?>
        <div class="stage-start__actions">
            <!-- 商用三合一对称体验看板 (Modular Data-Driven Portal) -->
            <div class="mode-portal">
                <div class="mode-portal__header">
                    <div class="lens-heading"><span class="lens-aperture" aria-hidden="true"></span>
                        <h1>光影照相馆</h1><span class="lens-english">PHOTO STUDIO</span>
                    </div>
                    <p class="lens-tip"><i class="fa fa-hand-pointer"></i> 轻触选择拍摄模式</p>
                </div>

                <?php include PathUtility::getAbsolutePath('template/components/start.portal_cards.php'); ?>

                <!-- 底部辅助工具栏 (相册/自定义/视频/刷新/解锁) -->
                <div class="mode-portal__toolbar">
                    <?php if ($config['gallery']['enabled']): ?>
                    <button type="button" class="mode-tool-btn gallery-button" title="浏览历史照片">
                        <i class="<?= $config['icons']['gallery'] ?>"></i>
                        <span>历史相册</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($config['custom']['enabled']): ?>
                    <button type="button" class="mode-tool-btn takeCustom" title="<?= htmlspecialchars($config['custom']['btn_text']) ?>">
                        <i class="<?= $config['icons']['take_custom'] ?>"></i>
                        <span><?= htmlspecialchars($config['custom']['btn_text']) ?></span>
                    </button>
                    <?php endif; ?>
                    <?php if ($config['video']['enabled']): ?>
                    <button type="button" class="mode-tool-btn takeVideo" title="录制视频">
                        <i class="<?= $config['icons']['take_video'] ?>"></i>
                        <span>录制视频</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($config['button']['reload']): ?>
                    <button type="button" class="mode-tool-btn reload" title="重新加载系统">
                        <i class="<?= $config['icons']['refresh'] ?>"></i>
                        <span>刷新</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($config['button']['show_cups']): ?>
                    <button type="button" class="mode-tool-btn cups-button" title="杯子比赛">
                        <i class="<?= $config['icons']['cups'] ?>"></i>
                        <span>比赛</span>
                    </button>
                    <?php endif; ?>
                    <?php if ($config['print']['enabled'] && $config['button']['show_printUnlock']): ?>
                    <button type="button" class="mode-tool-btn print-unlock-button <?= Photobooth\Service\PrintManagerService::getInstance()->isPrintLocked() ? '' : 'hidden' ?>" title="解锁打印">
                        <i class="<?= $config['icons']['print'] ?>"></i>
                        <span>解锁打印</span>
                    </button>
                    <?php endif; ?>
                </div>
            </div>
            
            <?php if ($config['rembg']['enabled'] ?? true): ?>
            <input type="file" id="uploadPhotoInput" accept="image/jpeg,image/png,image/webp,image/jpg" style="display:none;" />
            <?php endif; ?>
        </div>

    </div>
    <?php
    $screensaverMode = $config['screensaver']['mode'] ?? 'image';
$screensaverImageSource = $config['screensaver']['image_source'] ?? '';
$screensaverVideoSource = $config['screensaver']['video_source'] ?? '';

$screensaverSource = '';
if ($screensaverMode === 'image' && $screensaverImageSource) {
    $screensaverSource = PathUtility::getPublicPath($screensaverImageSource);
} elseif ($screensaverMode === 'video' && $screensaverVideoSource) {
    $screensaverSource = PathUtility::getPublicPath($screensaverVideoSource);
}
?>
    <div
        id="screensaver-overlay"
        class="screensaver-overlay"
        role="button"
        tabindex="0"
        aria-label="<?= htmlspecialchars(\Photobooth\Service\LanguageService::getInstance()->translate('screensaver_wake'), ENT_QUOTES, 'UTF-8') ?>"
        aria-hidden="true"
        data-mode="<?= $screensaverMode ?>"
        data-source="<?= $screensaverSource ?>"
        style="display: none;"
    >
        <div id="screensaver-text-top" class="screensaver-overlay__text screensaver-overlay__text--top"></div>
        <div id="screensaver-text-center" class="screensaver-overlay__text screensaver-overlay__text--center"></div>
        <div id="screensaver-text-bottom" class="screensaver-overlay__text screensaver-overlay__text--bottom"></div>
        <img id="screensaver-image" class="screensaver-overlay__image" alt="screensaver">
        <video id="screensaver-video" loop muted playsinline></video>
        <div class="screensaver-overlay__bar" aria-hidden="true">
            <div class="screensaver-overlay__brand">
                <div class="screensaver-overlay__logo screensaver-overlay__logo--image"><img src="<?= $assetService->getUrl('resources/img/hainnu-ai-emblem.svg') ?>" alt=""></div>
                <div class="screensaver-overlay__brand-text">
                    <span class="screensaver-overlay__title"><?= htmlspecialchars(!empty($config['start_screen']['title']) ? $config['start_screen']['title'] : 'PHOTOBOOTH') ?></span>
                    <span class="screensaver-overlay__status"><span class="screensaver-overlay__status-dot"></span>待机展示中 · 精彩瞬间轮播</span>
                </div>
            </div>
            <div class="screensaver-overlay__clock">
                <i class="fa fa-clock"></i>
                <span class="screensaver-overlay__clock-time">--:--</span>
            </div>
        </div>
        <div class="screensaver-overlay__dots" aria-hidden="true"></div>
    </div>

        <!-- 连拍选片工作台与局部重拍 Modal (Stage 4.1 & 4.2) -->
    <div class="burst-workbench-modal rotarygroup" id="burstWorkbenchModal" style="display:none;" aria-hidden="true">
        <div class="burst-workbench-backdrop" id="burstWorkbenchBackdrop"></div>
        <div class="burst-workbench-dialog">
            <div class="burst-workbench-header">
                <div class="burst-header-title">
                    <span class="burst-title-tag"><i class="fa fa-film"></i> 人生四格 · 连拍选片工作台</span>
                    <h3 class="burst-title-main">挑选您满意的 4 张照片 · 支持单张即时重拍</h3>
                </div>
                <div class="burst-header-actions">
                    <span class="burst-selection-count" id="burstSelectedCount">已选 4 / 4 张</span>
                    <button type="button" class="burst-close-btn" id="btnBurstClose" title="关闭工作台">
                        <i class="fa fa-times"></i>
                    </button>
                </div>
            </div>

            <!-- 6 张连拍工作区网格 -->
            <div class="burst-workbench-grid" id="burstWorkbenchGrid">
                <!-- 动态渲染 6 个连拍卡片 -->
            </div>

            <!-- 排版规格与主题配置栏 (Stage 4.3) -->
            <div class="burst-layout-bar">
                <div class="burst-option-group">
                    <span class="burst-option-label"><i class="fa fa-table-cells"></i> 相纸规格:</span>
                    <button type="button" class="burst-layout-btn active" data-layout="1x4_strip">
                        <i class="fa fa-grip-lines-vertical"></i> 1x4 韩式双长条 (带裁切虚线 ✂️)
                    </button>
                    <button type="button" class="burst-layout-btn" data-layout="2x2">
                        <i class="fa fa-table-cells-large"></i> 2x2 经典四宫格方形
                    </button>
                </div>

                <div class="burst-option-group">
                    <span class="burst-option-label"><i class="fa fa-palette"></i> 边框配色:</span>
                    <button type="button" class="burst-theme-pill active theme-white" data-theme="white">极简白</button>
                    <button type="button" class="burst-theme-pill theme-black" data-theme="black">复古黑</button>
                    <button type="button" class="burst-theme-pill theme-gray" data-theme="gray">高级灰</button>
                    <button type="button" class="burst-theme-pill theme-coffee" data-theme="coffee">复古咖</button>
                    <button type="button" class="burst-theme-pill theme-pink" data-theme="pink">元气粉</button>
                    <button type="button" class="burst-theme-pill theme-violet" data-theme="violet">电光紫</button>
                </div>
            </div>

            <!-- 底部生成与重拍动作栏 -->
            <div class="burst-workbench-footer">
                <button type="button" class="burst-btn-restart" id="btnBurstRestart">
                    <i class="fa fa-rotate-left"></i> 全部作废重新连拍
                </button>
                <button type="button" class="burst-btn-generate" id="btnGenerateCollage">
                    <i class="fa fa-wand-magic-sparkles"></i> 极速生成 300DPI 拼版相纸
                </button>
            </div>
        </div>
    </div>

    <!-- 商业支付开闸 Modal (Stage 5.3) -->
    <div class="pay-gate-modal rotarygroup" id="payGateModal" style="display:none;" aria-hidden="true">
        <div class="pay-gate-backdrop" id="payGateBackdrop"></div>
        <div class="pay-gate-dialog">
            <div class="pay-gate-header">
                <div class="pay-gate-title-box">
                    <span class="pay-gate-tag"><i class="fa fa-cash-register"></i> 商用无人值守 · 扫码开闸</span>
                    <h3 class="pay-gate-heading" id="payGateModeTitle">经典美颜大头贴</h3>
                </div>
                <button type="button" class="pay-gate-close" id="btnPayGateClose" title="返回首页">
                    <i class="fa fa-times"></i>
                </button>
            </div>

            <div class="pay-gate-body">
                <div class="pay-amount-box">
                    <span class="pay-currency">¥</span>
                    <span class="pay-amount" id="payGateAmount">19.90</span>
                    <span class="pay-amount-sub">/ 组</span>
                </div>

                <div class="pay-qr-container">
                    <div class="pay-qr-card wx">
                        <div class="pay-qr-badge"><i class="fa-brands fa-weixin"></i> 微信支付</div>
                        <img id="payQrWx" class="pay-qr-img" src="" alt="微信支付码" />
                    </div>
                    <div class="pay-qr-card ali">
                        <div class="pay-qr-badge"><i class="fa-brands fa-alipay"></i> 支付宝</div>
                        <img id="payQrAli" class="pay-qr-img" src="" alt="支付宝付款码" />
                    </div>
                </div>

                <div class="pay-countdown-box">
                    <i class="fa fa-clock"></i> 请在 <span id="payTimerVal">120</span> 秒内完成支付，支付成功将自动开闸启动
                </div>
            </div>

            <div class="pay-gate-footer">
                <button type="button" class="pay-mock-btn" id="btnPayMockSuccess" title="开发与演示模式快速开闸">
                    <i class="fa fa-bolt"></i> 模拟商户支付成功开闸 (Demo)
                </button>
            </div>
        </div>
    </div>
    <script>
        (function() {
            function updateClock() {
                var el = document.querySelector('#modernAppClock .clock-time');
                if (!el) return;
                var now = new Date();
                var h = String(now.getHours()).padStart(2, '0');
                var m = String(now.getMinutes()).padStart(2, '0');
                el.textContent = h + ':' + m;
            }
            updateClock();
            setInterval(updateClock, 1000);

            // Local readiness monitor. Never probe the public internet from a
            // kiosk: no uplink is a normal operating state.
            var statusBadge = document.getElementById('networkStatusBadge');
            var statusDot = document.getElementById('networkStatusDot');
            var statusText = document.getElementById('networkStatusText');
            var isChecking = false;

            function setOnline(online, latency) {
                if (!statusBadge || !statusDot || !statusText) return;
                if (online) {
                    statusBadge.classList.remove('is-offline');
                    statusBadge.classList.add('is-online');
                    statusDot.classList.remove('is-offline');
                    statusDot.classList.add('is-online');
                    statusText.textContent = '就绪';
                    statusBadge.title = '本机拍照服务正常' + (latency ? ' (' + latency + 'ms)' : '');
                } else {
                    statusBadge.classList.remove('is-online');
                    statusBadge.classList.add('is-offline');
                    statusDot.classList.remove('is-online');
                    statusDot.classList.add('is-offline');
                    statusText.textContent = '离线';
                    statusBadge.title = '未联网 · 无法连接百度';
                }
            }

            function checkNetwork() {
                if (isChecking) return;
                isChecking = true;

                var controller = window.AbortController ? new AbortController() : null;
                var timeoutId = setTimeout(function() {
                    if (controller) controller.abort();
                }, 2800);

                fetch('api/checkNetwork.php?_=' + Date.now(), {
                    cache: 'no-store',
                    signal: controller ? controller.signal : undefined
                })
                .then(function(res) {
                    clearTimeout(timeoutId);
                    return res.json();
                })
                .then(function(data) {
                    isChecking = false;
                    setOnline(!!(data && data.online), data ? data.latency : null);
                })
                .catch(function() {
                    clearTimeout(timeoutId);
                    isChecking = false;
                    setOnline(false);
                });
            }

            checkNetwork();
            setInterval(checkNetwork, 3000);
        })();
    </script>
</div>
