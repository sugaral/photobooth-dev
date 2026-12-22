<?php

/** @var array $config */

use Photobooth\Enum\FolderEnum;
use Photobooth\Utility\HotspotUtility;
use Photobooth\Utility\ImageTokenUtility;

require_once __DIR__ . '/lib/boot.php';

HotspotUtility::ensureStarted($config);

$image = (isset($_GET['image']) && $_GET['image'] !== '') ? basename((string) $_GET['image']) : '';
$token = (string) ($_GET['t'] ?? '');
$valid = $image !== '' && preg_match('/^[A-Za-z0-9._-]+$/', $image) && ImageTokenUtility::verify($image, $token);
$isVideo = $valid && in_array(strtolower(pathinfo($image, PATHINFO_EXTENSION)), ['mp4', 'webm', 'mov'], true);
$exists = $valid && is_file(FolderEnum::IMAGES->absolute() . DIRECTORY_SEPARATOR . $image);

$tokenQuery = $valid ? '&t=' . rawurlencode(ImageTokenUtility::token($image)) : '';
$inlineUrl = 'api/download.php?image=' . rawurlencode($image) . $tokenQuery . '&inline=1';
$downloadUrl = 'api/download.php?image=' . rawurlencode($image) . $tokenQuery;
if (!$valid) {
    http_response_code(403);
} elseif (!$exists) {
    http_response_code(404);
}
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
<title>照片领取 - 智能照相亭</title>
<style>
    * { margin: 0; padding: 0; box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
        font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
        background: #FFFDF5;
        color: #1a1a1a;
        min-height: 100vh;
        display: flex;
        flex-direction: column;
        align-items: center;
        padding: 20px 16px 40px;
    }
    .brand {
        margin: 8px 0 18px;
        text-align: center;
    }
    .brand-title {
        display: inline-block;
        font-size: 22px;
        font-weight: 900;
        letter-spacing: 2px;
        background: #FFD93D;
        border: 2.5px solid #1a1a1a;
        box-shadow: 4px 4px 0 #1a1a1a;
        padding: 8px 20px;
        transform: rotate(-1.5deg);
    }
    .brand-sub { margin-top: 10px; font-size: 13px; color: #666; letter-spacing: 1px; }
    .card {
        width: 100%;
        max-width: 420px;
        background: #fff;
        border: 2.5px solid #1a1a1a;
        box-shadow: 6px 6px 0 #1a1a1a;
        padding: 14px;
    }
    .card img, .card video {
        display: block;
        width: 100%;
        height: auto;
        border: 2px solid #1a1a1a;
        background: #f3f0e6;
    }
    .actions { width: 100%; max-width: 420px; margin-top: 20px; }
    .btn-download {
        display: block;
        width: 100%;
        text-align: center;
        text-decoration: none;
        font-size: 18px;
        font-weight: 800;
        color: #1a1a1a;
        background: #FF6B6B;
        border: 2.5px solid #1a1a1a;
        box-shadow: 5px 5px 0 #1a1a1a;
        padding: 15px 0;
        letter-spacing: 2px;
    }
    .btn-download:active { transform: translate(3px, 3px); box-shadow: 2px 2px 0 #1a1a1a; }
    .tip {
        margin-top: 16px;
        font-size: 13px;
        line-height: 1.8;
        color: #555;
        background: #fff;
        border: 2px dashed #1a1a1a;
        padding: 10px 14px;
        width: 100%;
        max-width: 420px;
    }
    .error-box {
        margin-top: 60px;
        background: #fff;
        border: 2.5px solid #1a1a1a;
        box-shadow: 6px 6px 0 #1a1a1a;
        padding: 30px 24px;
        text-align: center;
        max-width: 420px;
    }
    .error-box .code { font-size: 40px; font-weight: 900; color: #FF6B6B; }
    .error-box p { margin-top: 10px; font-size: 14px; color: #555; }

    /* Unified deep-navy dark phone download page */
    :root { color-scheme: dark; }
    body {
        background:
            radial-gradient(ellipse at 80% 0%, #1d3653 0%, transparent 57%),
            linear-gradient(145deg, #071422, #0b1b32 55%, #091422);
        color: #edf8ff;
    }
    .brand-title {
        color: #061927;
        background: #6df9dc;
        border: none;
        border-radius: 999px;
        box-shadow: 0 8px 24px rgba(109, 249, 220, 0.22);
        transform: none;
    }
    .brand-sub { color: #a7c2de; }
    .card {
        background: rgba(14, 32, 56, 0.95);
        border: 1px solid rgba(166, 206, 238, 0.24);
        border-radius: 18px;
        box-shadow: 0 22px 54px rgba(0, 0, 0, 0.58);
    }
    .card img, .card video {
        border: 1px solid rgba(166, 206, 238, 0.2);
        border-radius: 12px;
        background: #081628;
    }
    .btn-download {
        color: #ffffff;
        background: linear-gradient(135deg, #2563eb, #38bdf8);
        border: 1px solid rgba(147, 197, 253, 0.65);
        border-radius: 14px;
        box-shadow: 0 12px 28px rgba(37, 99, 235, 0.34);
    }
    .btn-download:active { transform: translateY(1px); box-shadow: 0 6px 16px rgba(37, 99, 235, 0.26); }
    .tip {
        color: #a7c2de;
        background: rgba(14, 32, 56, 0.88);
        border: 1px dashed rgba(166, 206, 238, 0.28);
        border-radius: 12px;
    }
    .error-box {
        background: rgba(14, 32, 56, 0.95);
        border: 1px solid rgba(166, 206, 238, 0.24);
        border-radius: 18px;
        box-shadow: 0 22px 54px rgba(0, 0, 0, 0.58);
    }
    .error-box .code { color: #6df9dc; text-shadow: none; }
    .error-box p { color: #a7c2de; }
</style>
</head>
<body>
<?php if ($exists): ?>
    <div class="brand">
        <div class="brand-title">照片领取</div>
        <div class="brand-sub">智能照相亭 · 记录美好瞬间</div>
    </div>
    <div class="card">
        <?php if ($isVideo): ?>
            <video src="<?= htmlspecialchars($inlineUrl) ?>" controls playsinline></video>
        <?php else: ?>
            <img src="<?= htmlspecialchars($inlineUrl) ?>" alt="您的照片">
        <?php endif; ?>
    </div>
    <div class="actions">
        <a class="btn-download" href="<?= htmlspecialchars($downloadUrl) ?>">保存到手机</a>
    </div>
    <div class="tip">
        若点击按钮没有反应（如微信内置浏览器），可直接<b>长按上方图片</b>，选择“保存图片”。
    </div>
<?php else: ?>
    <div class="error-box">
        <div class="code">404</div>
        <p>照片不存在或已被删除。<br>请回到照相亭重新扫码。</p>
    </div>
<?php endif; ?>
</body>
</html>
