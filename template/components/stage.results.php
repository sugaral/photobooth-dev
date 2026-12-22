<?php

use Photobooth\Utility\ComponentUtility;

$rembgEnabled = !isset($config['rembg']['enabled']) || !empty($config['rembg']['enabled']);
$filtersEnabled = !isset($config['filters']['enabled']) || !empty($config['filters']['enabled']);
$mattingGpuMode = strtolower(trim((string)($config['rembg']['gpu_mode'] ?? 'auto')));
$mattingCpuThreads = (int)($config['rembg']['cpu_threads'] ?? 8);
$mattingCpuPct = isset($config['rembg']['cpu_usage_percent']) ? (int)$config['rembg']['cpu_usage_percent'] : 0;
$mattingEngine = strtolower(trim((string)($config['rembg']['engine'] ?? 'birefnet')));
// Match the service's model search locations. No model path is sent to the browser.
$mattingRoots = array_filter([
    getenv('PHOTOBOOTH_MODELS_DIR'),
    dirname(__DIR__, 2) . '/models',
    getenv('USERPROFILE') ? getenv('USERPROFILE') . '/.rembg/models' : null,
    getenv('HOME') ? getenv('HOME') . '/.rembg/models' : null,
]);
$canUseFastMatte = $canUseFineMatte = false;
foreach ($mattingRoots as $root) {
    $canUseFastMatte = $canUseFastMatte || is_file($root . '/bria-rmbg/bria-rmbg.onnx');
    $canUseFineMatte = $canUseFineMatte || is_file($root . '/birefnet-portrait/birefnet-portrait.onnx');
}
$mattingStageTag = $mattingEngine === 'rmbg14'
    ? 'RMBG-1.4 · CPU FAST'
    : ($mattingEngine === 'rmbg2' ? 'RMBG-2.0 · PRECISION MATTE' : 'BiRefNet · HAIRLINE ALPHA');
$mattingDeviceTag = $mattingGpuMode === 'cpu'
    ? ($mattingCpuPct > 0
        ? ('CPU ' . $mattingCpuPct . '% (' . $mattingCpuThreads . 'T) · PORTRAIT')
        : ('CPU ' . $mattingCpuThreads . 'T · PORTRAIT'))
    : ($mattingGpuMode === 'gpu' ? 'PURE GPU · PORTRAIT' : 'GPU PORTRAIT');

echo '<div class="stage stage--result rotarygroup" data-stage="result">';

// Dynamic Visual Cutout & Background Separation Layer
echo '
<div class="stage-cutout-viewport" id="stageCutoutViewport" style="display:none;">
    <div class="stage-cutout-canvas-frame" id="stageCutoutCanvasFrame">
        <div class="stage-cutout-bg" id="stageCutoutBg"></div>
        <div class="stage-cutout-person" id="stageCutoutPerson">
            <img id="stagePersonImg" src="" alt="Person Cutout" />
        </div>
        <canvas class="stage-cutout-composite-canvas" id="stageCutoutCompositeCanvas"></canvas>
        <canvas class="stage-contour-canvas" id="stageContourCanvas"></canvas>
    </div>

    <!-- Cutout Person Interactive Resizer & Selection Controls (Sibling above clip frame so handles never clip) -->
    <div class="stage-person-transform-box" id="stagePersonTransformBox" style="display:none;">
        <div class="person-transform-outline"></div>
        <div class="person-transform-handle handle-tl" data-handle="tl"></div>
        <div class="person-transform-handle handle-tr" data-handle="tr"></div>
        <div class="person-transform-handle handle-bl" data-handle="bl"></div>
        <div class="person-transform-handle handle-br" data-handle="br"></div>
        <div class="person-transform-tip"><i class="fa fa-arrows-up-down-left-right"></i> 拖拽移动人像 · 滚轮/四角缩放</div>
    </div>

    <!-- Custom Template Interactive Resizer & Transform Controls -->
    <div class="stage-transform-box" id="stageTransformBox" style="display:none;">
        <div class="transform-outline"></div>
        <div class="transform-handle handle-tl" data-handle="tl"></div>
        <div class="transform-handle handle-tr" data-handle="tr"></div>
        <div class="transform-handle handle-bl" data-handle="bl"></div>
        <div class="transform-handle handle-br" data-handle="br"></div>
        <div class="transform-move-tip"><i class="fa fa-arrows-up-down-left-right"></i> 拖动调整背景位置 · 四角缩放</div>
    </div>

    <div class="stage-person-resizer-bar" id="stagePersonResizerBar" style="display:none;">
        <span class="resizer-label"><i class="fa fa-user"></i> 人像比例:</span>
        <button type="button" class="resizer-btn" id="btnPersonScaleMinus" title="缩小人像"><i class="fa fa-minus"></i></button>
        <span class="resizer-val" id="lblPersonScaleVal">100%</span>
        <button type="button" class="resizer-btn" id="btnPersonScalePlus" title="放大人像"><i class="fa fa-plus"></i></button>
        <button type="button" class="resizer-btn resizer-action" id="btnPersonReset" title="居中重置"><i class="fa fa-undo"></i> 居中重置</button>
        <label class="resizer-relight-toggle" title="开启后在完成并应用时重新匹配背景光照">
            <input type="checkbox" id="chkEnableRelightOnConfirm" class="js-relight-confirm-checkbox">
            <span>重新匹配光照（CPU 模式耗时较久）</span>
        </label>
        <button type="button" class="resizer-btn resizer-action resizer-confirm" id="btnPersonConfirm" title="将人像与背景合成为一张成片"><i class="fa fa-check"></i> 完成并应用</button>
    </div>
    <div class="stage-bg-resizer-bar" id="stageBgResizerBar" style="display:none;">
        <span class="resizer-label"><i class="fa fa-expand"></i> 模板尺寸:</span>
        <button type="button" class="resizer-btn" id="btnBgScaleMinus" title="缩小"><i class="fa fa-minus"></i></button>
        <span class="resizer-val" id="lblBgScaleVal">100%</span>
        <button type="button" class="resizer-btn" id="btnBgScalePlus" title="放大"><i class="fa fa-plus"></i></button>
        <button type="button" class="resizer-btn resizer-action" id="btnBgScaleFit" title="铺满"><i class="fa fa-maximize"></i> 铺满</button>
        <button type="button" class="resizer-btn resizer-action" id="btnBgScaleReset" title="重置"><i class="fa fa-undo"></i> 重置</button>
        <label class="resizer-relight-toggle" title="开启后在完成并应用时重新匹配背景光照">
            <input type="checkbox" id="chkBgEnableRelightOnConfirm" class="js-relight-confirm-checkbox">
            <span>重新匹配光照（CPU 模式耗时较久）</span>
        </label>
        <button type="button" class="resizer-btn resizer-action resizer-confirm" id="btnBgConfirm" title="将人像与背景合成为一张成片"><i class="fa fa-check"></i> 完成并应用</button>
    </div>
</div>

<!-- AI Matting Loading Feedback Overlay (Full-Stage Immersive Widescreen Studio Scanner) -->
<div class="stage-matting-loader" id="stageMattingLoader" style="display:none;" aria-live="polite">
    <div class="stage-matting-loader-backdrop">
        <div class="matting-aurora matting-aurora--a"></div>
        <div class="matting-aurora matting-aurora--b"></div>
        <div class="matting-aurora matting-aurora--c"></div>
        <div class="matting-dot-grid"></div>
    </div>
    <div class="stage-matting-loader-card stage-matting-studio-hud">
        <div class="matting-hud-stage">
            <canvas id="stageMattingCanvas" class="matting-hud-canvas"></canvas>
            <div class="matting-hud-reticles" aria-hidden="true">
                <i class="tl"></i><i class="tr"></i><i class="bl"></i><i class="br"></i>
            </div>
            <div class="matting-hud-tag matting-hud-tag--tl">
                <span class="matting-live-dot"></span>
                <span id="stageMattingStageTag">' . htmlspecialchars($mattingStageTag, ENT_QUOTES, 'UTF-8') . '</span>
            </div>
            <div class="matting-hud-tag matting-hud-tag--br">
                <span id="stageMattingGpuTag">' . htmlspecialchars($mattingDeviceTag, ENT_QUOTES, 'UTF-8') . '</span>
            </div>
        </div>
        <div class="matting-hud-panel">
            <div class="matting-hud-badge">
                <span class="matting-live-dot"></span>
                <span id="stageMattingBadgeText">AI 抠图工作室 · 实时图层分离</span>
            </div>
            <h2 class="stage-matting-title" id="stageMattingTitle">正在精修发丝级人像图层</h2>
            <p class="stage-matting-desc" id="stageMattingEngineHint">正在精确分离人像主体轮廓与微米级发丝边缘…</p>

            <div class="matting-steps" id="stageMattingSteps">
                <div class="matting-step is-active" data-step="0">
                    <span class="matting-step-idx">01</span>
                    <div class="matting-step-copy">
                        <strong>人像主体语义定位</strong>
                        <span>人物与姿态分割</span>
                    </div>
                    <i class="matting-step-state"></i>
                </div>
                <div class="matting-step" data-step="1">
                    <span class="matting-step-idx">02</span>
                    <div class="matting-step-copy">
                        <strong>发丝级 Alpha 透明通道提取</strong>
                        <span>亚像素发丝级透明抠图</span>
                    </div>
                    <i class="matting-step-state"></i>
                </div>
                <div class="matting-step" data-step="2">
                    <span class="matting-step-idx">03</span>
                    <div class="matting-step-copy">
                        <strong>边缘去溢色与色彩净化</strong>
                        <span>前景边缘净化</span>
                    </div>
                    <i class="matting-step-state"></i>
                </div>
                <div class="matting-step" data-step="3">
                    <span class="matting-step-idx">04</span>
                    <div class="matting-step-copy">
                        <strong>场景光影匹配与自然合层</strong>
                        <span>环境光智能融合</span>
                    </div>
                    <i class="matting-step-state"></i>
                </div>
            </div>

            <div class="matting-hud-meter">
                <div class="matting-hud-meter-top">
                    <div class="matting-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
                    <div class="matting-hud-stats">
                        <span class="matting-hud-elapsed" id="stageMattingElapsed">00:00</span>
                        <span class="matting-hud-pct" id="stageMattingPct">18%</span>
                    </div>
                </div>
                <div class="matting-progress-track" aria-hidden="true">
                    <i id="stageMattingProgressFill"></i>
                </div>
            </div>
            <div class="matting-hud-actions" id="stageMattingCancelWrap" style="display:none;">
                <button type="button" class="matting-hud-cancel-btn" id="btnCancelRelight">
                    <i class="fa fa-xmark"></i> 取消光影重建，返回图层编辑
                </button>
            </div>
        </div>
    </div>
</div>
';

echo '<div class="stage-inner">';

// Left Sidebar for Results Action Buttons with 3 Structured Zones
echo '<aside class="result-sidebar buttonbar buttonbar--sidebar" id="resultSidebar">';

// 1. 创作修图区 (Editing & Dressing Zone)
echo '<div class="sidebar-section sidebar-section--edit">';
echo '<div class="sidebar-section-title"><i class="fa fa-wand-magic-sparkles"></i> 创作修图</div>';
echo '<div class="sidebar-section-buttons">';
if ($rembgEnabled && $canUseFastMatte && $canUseFineMatte && in_array($mattingGpuMode, ['cpu', 'auto'], true)) {
    $fineEngine = $mattingEngine === 'rmbg2' ? 'rmbg2' : 'birefnet';
    echo '<div id="mattingQuality" role="radiogroup" aria-label="抠图速度与细节">';
    echo '<label title="优先速度，先检查头发与手部边缘"><input type="radio" name="sceneQuality" value="rmbg14"'
        . ($mattingEngine === 'rmbg14' ? ' checked' : '') . '><span><i class="fa fa-bolt"></i> 快速</span></label>';
    echo '<label title="优先保留发丝细节，处理时间较长"><input type="radio" name="sceneQuality" value="' . $fineEngine . '"'
        . ($mattingEngine !== 'rmbg14' ? ' checked' : '') . '><span><i class="fa fa-feather"></i> 精细</span></label>';
    echo '</div>';
}
echo '<button type="button" class="button rotaryfocus classic-result-action rembgbtn" data-command="rembgbtn" id="btnClassicCustomBg" title="智能人像抠图与更换背景" style="display:none;"><span class="button--icon fa fa-scissors"></span><span class="button--label">抠图换景</span></button>';
echo '<button type="button" class="button rotaryfocus classic-result-action rembg-undo-btn" id="btnUndoRembgMerge" title="撤销合层，恢复合层前状态" style="display:none;"><span class="button--icon fa fa-rotate-left"></span><span class="button--label">撤销合层</span></button>';
if ($filtersEnabled) {
    echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnClassicToggleFilters" title="选择成片滤镜"><span class="button--icon fa fa-sliders"></span><span class="button--label">成片滤镜</span></button>';
}
echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnClassicToggleFrame" title="添加或移除潮流边框"><span class="button--icon fa fa-border-all"></span><span class="button--label">边框</span></button>';
echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnClassicAddSignature" title="添加手写签名"><span class="button--icon fa fa-signature"></span><span class="button--label">手写签名</span></button>';
echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnClassicInsertText" title="手写插入文字"><span class="button--icon fa fa-pen-nib"></span><span class="button--label">手写插入</span></button>';
echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnClassicOpenStickers" title="添加潮流贴纸"><span class="button--icon fa fa-icons"></span><span class="button--label">贴纸</span></button>';
echo '</div>'; // .sidebar-section-buttons
echo '</div>'; // .sidebar-section--edit

// 2. 出片交付区 (Delivery Zone: Primary Print & Proofing)
echo '<div class="sidebar-section sidebar-section--delivery">';
echo '<div class="sidebar-section-title"><i class="fa fa-circle-check"></i> 出片交付</div>';
echo '<div class="sidebar-section-buttons">';
if ($config['print']['enabled'] && $config['print']['from_result']) {
    echo ComponentUtility::renderButton('print', $config['icons']['print'], 'printbtn', true, ['class' => 'primary-delivery-btn']);
}
echo '<button type="button" class="button rotaryfocus classic-result-action" id="btnCommercialPrintPreview" title="业务冲印成片预览"><span class="button--icon fa fa-eye"></span><span class="button--label">冲印预览</span></button>';
if ($config['qr']['enabled']) {
    echo '<button type="button" class="button rotaryfocus classic-result-action qrbtn" data-command="qrbtn" title="手机扫码下载照片"><span class="button--icon fa fa-qrcode"></span><span class="button--label">扫码下载</span></button>';
}
if ($config['ui']['result_buttons']) {
    if ($config['mail']['enabled']) {
        echo ComponentUtility::renderButton('mail', $config['icons']['mail'], 'mailbtn');
    }
}
echo '</div>'; // .sidebar-section-buttons
echo '</div>'; // .sidebar-section--delivery

// 3. 重拍与辅助区 (Retake & Utility Zone)
echo '<div class="sidebar-section sidebar-section--utility">';
echo '<div class="sidebar-section-title"><i class="fa fa-camera-rotate"></i> 快捷辅助</div>';
echo '<div class="sidebar-section-buttons">';
if ($config['ui']['result_buttons'] && !$config['button']['force_buzzer']) {
    if ($config['picture']['enabled']) {
        echo ComponentUtility::renderButton('newPhoto', $config['icons']['take_picture'], 'newpic');
    }
    if ($config['custom']['enabled']) {
        echo ComponentUtility::renderButton('newCustom', $config['icons']['take_custom'], 'newcustom');
    }
    if ($config['video']['enabled']) {
        echo ComponentUtility::renderButton('newVideo', $config['icons']['take_video'], 'newvideo');
    }
}
if ($config['ui']['result_buttons'] && $config['gallery']['enabled']) {
    echo ComponentUtility::renderButton('gallery', $config['icons']['gallery'], 'gallerybtn');
}
if ($config['button']['homescreen']) {
    echo ComponentUtility::renderButton('home', $config['icons']['home'], 'homebtn');
}
echo '</div>'; // .sidebar-section-buttons
echo '</div>'; // .sidebar-section--utility

echo '</aside>';
echo '
<div class="classic-paper-spec-badge" id="classicPaperSpecBadge">
    <div class="paper-spec-content">
        <i class="fa fa-print"></i>
        <span class="paper-spec-title" id="lblResultPaperTitle">6寸标准相纸 (4" × 6")</span>
        <span class="paper-spec-divider">·</span>
        <span class="paper-spec-sub" id="lblResultPaperDetail">300 DPI 富士晶彩冲印 · 1200×1800px</span>
    </div>
    <button type="button" class="paper-spec-proof-btn" id="btnHeaderPrintProof">
        <i class="fa fa-eye"></i> 业务冲印预览
    </button>
</div>
';
echo '</div>'; // .stage-inner

// Photo overlays & interactive floating components directly under .stage--result
echo '<img id="classicFrameOverlay" class="classic-frame-overlay" src="resources/img/frames/frame.png" alt="" aria-hidden="true" style="display:none;" />';
echo '<div class="sticker-canvas-overlay" id="stickerCanvasOverlay" style="display:none;"></div>';
echo '</div>'; // .stage--result

// Filter Selection Drawer (Outside stage--result for root viewport positioning)
echo '
<div class="editor-drawer classic-filter-drawer rotarygroup" id="classicFilterQuickBar" style="display:none;" aria-hidden="true">
    <div class="editor-drawer-heading">
        <h2><i class="fa fa-sliders"></i> 滤镜 · 36 款</h2>
        <button type="button" id="btnClassicFilterClose" class="rotaryfocus" aria-label="关闭滤镜">×</button>
    </div>
    <div class="editor-filter-grid"></div>
</div>
';

// Right-side Drawer for AI Cutout & Background Selection (Outside stage--result for root viewport positioning)
echo '
<div class="rembg-drawer rotarygroup" id="rembgModal" style="display:none;" aria-hidden="true">
    <div class="rembg-drawer-header">
        <div class="rembg-drawer-title">
            <i class="fa fa-wand-magic-sparkles"></i>
            <span>更换背景模板</span>
        </div>
        <button type="button" class="rembg-drawer-close-btn rotaryfocus" id="btnRembgClose" title="继续调整，不会保存或合成">
            <i class="fa fa-times"></i>
            <span class="sr-only">关闭背景列表，继续调整</span>
        </button>
    </div>
    <div class="rembg-drawer-toolbar">
        <label class="rembg-upload-btn" id="lblUploadTemplate" for="rembgTemplateUpload">
            <i class="fa fa-cloud-arrow-up"></i>
            <span>上传自定义背景</span>
            <input type="file" id="rembgTemplateUpload" accept="image/png,image/jpeg,image/webp" style="display:none;">
        </label>
        <span id="rembgSelectedName" class="rembg-selected-name" style="display:none;">透明背景 (PNG)</span>
    </div>
    
    <!-- Vertically scrollable background image list -->
    <div class="rembg-scrollable-list" id="rembgTemplateGrid">
        <!-- Dynamically populated background cards -->
    </div>

    <div class="rembg-quality-panel" aria-label="合成质量设置">
        <label>
            <span>背景景深</span>
            <select id="rembgDofMode">
                <option value="off" selected>清晰背景</option>
                <option value="natural">自然景深</option>
                <option value="strong">明显虚化</option>
            </select>
        </label>
        <label>
            <span>成片细节</span>
            <select id="rembgDetailMode">
                <option value="soft">柔和</option>
                <option value="auto" selected>自动均衡</option>
                <option value="crisp">清晰锐化</option>
                <option value="off">关闭</option>
            </select>
        </label>
        <p>景深可实时预览，成片细节在「完成并应用」时生效。</p>
    </div>
    
    <div class="rembg-drawer-footer">
        <p class="rembg-drawer-hint">关闭列表不会保存；调整完成后请点击画布上的「完成并应用」。</p>
        <button type="button" class="rembg-btn-footer rembg-btn-revert" id="btnRembgRevert" style="flex: 1;">
            <i class="fa fa-undo"></i>
            <span>放弃修改，还原原图</span>
        </button>
    </div>
</div>

<!-- Classic Photobooth Stickers Drawer -->
<div class="sticker-drawer rotarygroup" id="stickerModal" style="display:none;" aria-hidden="true">
    <div class="sticker-drawer-header">
        <div class="sticker-drawer-title">
            <i class="fa fa-icons"></i>
            <span>潮流大头贴装扮</span>
        </div>
        <button type="button" class="sticker-drawer-close-btn rotaryfocus" id="btnStickerClose" title="关闭">
            <i class="fa fa-times"></i>
        </button>
    </div>
    <div class="sticker-drawer-tabs">
        <button type="button" class="sticker-tab-pill active" data-category="cute">
            <i class="fa fa-face-smile"></i> 萌趣表情
        </button>
        <button type="button" class="sticker-tab-pill" data-category="props">
            <i class="fa fa-hat-wizard"></i> 潮流配饰
        </button>
        <button type="button" class="sticker-tab-pill" data-category="text">
            <i class="fa fa-stamp"></i> 印章文字
        </button>
    </div>
    <div class="sticker-drawer-body">
        <div class="sticker-grid" id="stickerGridCute">
            <button type="button" class="sticker-item" data-type="emoji" data-content="❤️"><span>❤️</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="✨"><span>✨</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🐱"><span>🐱</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🌸"><span>🌸</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🍓"><span>🍓</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🐶"><span>🐶</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🎀"><span>🎀</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🍑"><span>🍑</span></button>
        </div>
        <div class="sticker-grid" id="stickerGridProps" style="display:none;">
            <button type="button" class="sticker-item" data-type="emoji" data-content="🕶️"><span>🕶️</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="👑"><span>👑</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="👒"><span>👒</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🐰"><span>🐰</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🦋"><span>🦋</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🎈"><span>🎈</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🎂"><span>🎂</span></button>
            <button type="button" class="sticker-item" data-type="emoji" data-content="🎧"><span>🎧</span></button>
        </div>
        <div class="sticker-grid" id="stickerGridText" style="display:none;">
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="人生四格"><span>人生四格</span></button>
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="快乐每一天"><span>快乐每一天</span></button>
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="好闺蜜"><span>好闺蜜</span></button>
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="好心情"><span>好心情</span></button>
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="美好回忆"><span>美好回忆</span></button>
            <button type="button" class="sticker-item sticker-item--stamp" data-type="stamp" data-content="甜蜜时刻"><span>甜蜜时刻</span></button>
        </div>
    </div>
    <div class="sticker-drawer-footer">
        <button type="button" class="sticker-footer-btn sticker-btn-clear" id="btnStickerClear">
            <i class="fa fa-trash-can"></i> <span>清空贴纸</span>
        </button>
        <button type="button" class="sticker-footer-btn sticker-btn-done" id="btnStickerSave">
            <i class="fa fa-check"></i> <span>完成装扮</span>
        </button>
    </div>
</div>

<!-- In-page Touch Signature Modal (Replaces window.prompt) -->
<div class="signature-drawer rotarygroup" id="signatureModal" style="display:none;" aria-hidden="true">
    <div class="signature-drawer-header">
        <div class="signature-drawer-title">
            <i class="fa fa-signature"></i>
            <span>添加个性签名与寄语</span>
        </div>
        <button type="button" class="signature-drawer-close-btn rotaryfocus" id="btnSignatureClose" title="关闭">
            <i class="fa fa-times"></i>
        </button>
    </div>
    <div class="signature-drawer-body"></div>
    <div class="signature-drawer-footer">
        <button type="button" class="signature-footer-btn signature-btn-cancel" id="btnSignatureCancel">
            <i class="fa fa-times"></i> <span>取消</span>
        </button>
        <button type="button" class="signature-footer-btn signature-btn-confirm" id="btnSignatureConfirm">
            <i class="fa fa-check"></i> <span>添加到照片</span>
        </button>
    </div>
</div>

<!-- In-page Touch Handwriting Text Insert Modal -->
<div class="signature-drawer rotarygroup text-drawer" id="textModal" style="display:none;" aria-hidden="true">
    <div class="signature-drawer-header">
        <div class="signature-drawer-title">
            <i class="fa fa-pen-nib"></i>
            <span>手写文字插入</span>
        </div>
        <button type="button" class="signature-drawer-close-btn rotaryfocus" id="btnTextClose" title="关闭">
            <i class="fa fa-times"></i>
        </button>
    </div>
    <div class="text-drawer-body">
        <div class="hw-controls-bar">
            <div class="hw-pen-pills">
                <button type="button" class="hw-pen-pill active" data-hw-pen="0">圆珠笔</button>
                <button type="button" class="hw-pen-pill" data-hw-pen="1">霓虹发光</button>
                <button type="button" class="hw-pen-pill" data-hw-pen="2">荧光笔</button>
                <button type="button" class="hw-pen-pill" data-hw-pen="3">马克笔</button>
            </div>
            <div class="hw-tools-right">
                <label class="hw-width-box" for="textHandwriteWidth">
                    <span>粗细</span>
                    <input type="range" id="textHandwriteWidth" min="0.30" max="2.00" step="0.05" value="1.00" />
                    <span class="hw-width-val" id="textHandwriteWidthVal">1.00x</span>
                </label>
                <button type="button" class="hw-mini-btn" id="btnTextHwUndo" disabled><i class="fa fa-rotate-left"></i> 撤销</button>
                <button type="button" class="hw-mini-btn" id="btnTextHwClear" disabled><i class="fa fa-eraser"></i> 清空</button>
            </div>
        </div>
        <div class="hw-color-row">
            <div class="text-color-swatches" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                <button type="button" class="text-swatch active" data-color="#ffffff" style="background:#ffffff;border:2px solid #7555cd;width:26px;height:26px;border-radius:50%;cursor:pointer;box-shadow:0 1px 4px rgba(0,0,0,0.2);" title="纯白"></button>
                <button type="button" class="text-swatch" data-color="#111827" style="background:#111827;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;" title="曜石黑"></button>
                <button type="button" class="text-swatch" data-color="#ff007f" style="background:#ff007f;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;box-shadow:0 0 6px #ff007f;" title="荧光粉"></button>
                <button type="button" class="text-swatch" data-color="#00f5ff" style="background:#00f5ff;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;box-shadow:0 0 6px #00f5ff;" title="霓虹青"></button>
                <button type="button" class="text-swatch" data-color="#ffe600" style="background:#ffe600;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;box-shadow:0 0 6px #ffe600;" title="亮黄"></button>
                <button type="button" class="text-swatch" data-color="#ef4444" style="background:#ef4444;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;" title="中国红"></button>
                <button type="button" class="text-swatch" data-color="#8b5cf6" style="background:#8b5cf6;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;" title="梦幻紫"></button>
                <button type="button" class="text-swatch" data-color="#eab308" style="background:#eab308;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;" title="香槟金"></button>
                <button type="button" class="text-swatch" data-color="#10b981" style="background:#10b981;border:2px solid transparent;width:26px;height:26px;border-radius:50%;cursor:pointer;" title="薄荷绿"></button>
            </div>
            <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:#a7c2de;cursor:pointer;">
                自定义色 <input type="color" id="textColorPicker" value="#ffffff" style="width:26px;height:26px;border:none;border-radius:6px;cursor:pointer;background:none;padding:0;" />
            </label>
        </div>
        <div class="hw-pad-stage">
            <svg id="textHandwriteCanvas" viewBox="0 0 640 360" xmlns="http://www.w3.org/2000/svg"></svg>
            <div class="hw-pad-placeholder" id="textHandwritePlaceholder">
                <i class="fa fa-pen-nib" style="font-size:24px;opacity:0.7;"></i>
                <span>在此区域手写文字，写完点击下方“插入到照片”</span>
            </div>
        </div>
    </div>
    <div class="signature-drawer-footer" style="margin-top:10px;display:flex;gap:10px;justify-content:flex-end;">
        <button type="button" class="signature-footer-btn signature-btn-cancel" id="btnTextCancel" style="padding:8px 16px;border-radius:10px;border:1px solid rgba(166,206,238,0.28);background:#142a48;cursor:pointer;font-weight:600;color:#edf8ff;">
            <i class="fa fa-times"></i> 取消
        </button>
        <button type="button" class="signature-footer-btn signature-btn-confirm" id="btnTextAddOnPhoto" style="padding:8px 20px;border-radius:10px;border:none;background:linear-gradient(135deg,#2563eb,#38bdf8);color:#fff;cursor:pointer;font-weight:700;box-shadow:0 4px 14px rgba(37,99,235,0.35);">
            <i class="fa fa-plus"></i> <span id="btnTextActionLabel">插入到照片</span>
        </button>
    </div>
</div>

<!-- 业务打印效果预览模态框 (Commercial Print Proofing Modal) -->
<div class="commercial-print-modal rotarygroup" id="commercialPrintModal" style="display:none;" aria-hidden="true">
    <div class="commercial-print-backdrop" id="commercialPrintBackdrop"></div>
    <div class="commercial-print-dialog">
        <div class="commercial-print-header">
            <div class="print-header-title">
                <i class="fa fa-print"></i>
                <div>
                    <h3>业务打印成片效果预览</h3>
                    <p>专业相纸质感模拟 · 3mm 出血裁切线检测 · 工业冲印交付规格</p>
                </div>
            </div>
            <button type="button" class="commercial-print-close-btn" id="btnCommercialPrintClose" title="关闭预览">
                <i class="fa fa-times"></i>
            </button>
        </div>
        
        <div class="commercial-print-body">
            <!-- 左侧：真实相纸排版渲染与装裱打样 -->
            <div class="commercial-print-stage">
                <div class="print-paper-mockup print-paper-finish--glossy" id="printPaperMockup">
                    <!-- 出血参考线 (3mm Bleed Reference Line) -->
                    <div class="print-bleed-guide" id="printBleedGuide">
                        <span class="bleed-label">3mm 工业冲印出血裁切线</span>
                    </div>
                    <!-- 真实照片成片内容 -->
                    <div class="print-photo-container" id="printPhotoContainer">
                        <img id="printProofPhotoImg" src="" alt="业务冲印成片打样" />
                    </div>
                    <!-- 相纸底部品牌微标水印 (富士/DNP 冲印标) -->
                    <div class="print-paper-watermark" id="printPaperWatermark">
                        <span>富士专业干式冲印 · 商用自助机版本</span>
                    </div>
                </div>
            </div>

            <!-- 右侧：冲印质感切换与工业参数 -->
            <div class="commercial-print-controls">
                <!-- 相纸规格 -->
                <div class="print-control-section">
                    <span class="pcontrol-label"><i class="fa fa-ruler-combined"></i> 交付版式规格:</span>
                    <div class="pcontrol-spec-card">
                        <strong id="printSpecName">6寸标准相纸 (4" × 6")</strong>
                        <span id="printSpecDimension">102mm × 152mm (300 DPI 印刷级)</span>
                        <span id="printSpecResolution">有效像素: 1200 × 1800 px</span>
                    </div>
                </div>

                <!-- 相纸材质模拟 -->
                <div class="print-control-section">
                    <span class="pcontrol-label"><i class="fa fa-layer-group"></i> 相纸表面质感:</span>
                    <div class="print-finish-selector">
                        <button type="button" class="finish-chip active" data-finish="glossy">
                            <i class="fa fa-sun"></i> 富士晶彩光面
                        </button>
                        <button type="button" class="finish-chip" data-finish="matte">
                            <i class="fa fa-cloud"></i> 柯达尊爵绒面
                        </button>
                        <button type="button" class="finish-chip" data-finish="pearl">
                            <i class="fa fa-gem"></i> 艺术细砂珍珠面
                        </button>
                    </div>
                </div>

                <!-- 视口与辅助线 -->
                <div class="print-control-section">
                    <span class="pcontrol-label"><i class="fa fa-crop-simple"></i> 印前校准辅助:</span>
                    <div class="print-toggle-row">
                        <label class="print-toggle-label">
                            <input type="checkbox" id="chkShowBleed" checked>
                            <span>显示 3mm 出血裁切线 (工业冲印标准)</span>
                        </label>
                    </div>
                    <div class="print-toggle-row">
                        <label class="print-toggle-label">
                            <input type="checkbox" id="chkShowWatermark" checked>
                            <span>底部装裱微标 (相纸真实边框)</span>
                        </label>
                    </div>
                </div>

                <!-- 打印机设备状态 -->
                <div class="print-control-section">
                    <span class="pcontrol-label"><i class="fa fa-microchip"></i> 冲印硬件就绪状态:</span>
                    <div class="printer-status-box">
                        <div class="pstatus-dot dot-online"></div>
                        <div class="pstatus-info">
                            <strong>工业级热升华 / 干式相纸打印机</strong>
                            <span>DNP / FUJIFILM · 自动色温补偿就绪</span>
                        </div>
                    </div>
                </div>

                <!-- 底部操作按钮 -->
                <div class="print-action-row">
                    ';
if ($config['print']['enabled'] && $config['print']['from_result']) {
    echo '
                    <button type="button" class="print-modal-btn print-btn-confirm" id="btnModalTriggerPrint">
                        <i class="fa fa-print"></i> 立即送入打印机
                    </button>
';
}
echo '
                    <button type="button" class="print-modal-btn print-btn-back" id="btnModalBackEdit">
                        <i class="fa fa-arrow-left"></i> 返回继续修图
                    </button>
                </div>
            </div>
        </div>
    </div>
</div>
';
