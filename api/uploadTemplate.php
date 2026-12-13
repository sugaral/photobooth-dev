<?php

require_once __DIR__ . '/../lib/boot.php';

use Photobooth\Service\LanguageService;

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['error' => 'Method Not Allowed']);
    exit;
}

checkCsrfOrFail($_POST);

if (!isset($_FILES['template']) || $_FILES['template']['error'] !== UPLOAD_ERR_OK) {
    echo json_encode(['error' => 'No valid template file uploaded']);
    exit;
}

$file = $_FILES['template'];
$allowedExtensions = ['jpg', 'jpeg', 'png', 'webp'];
$extension = strtolower(pathinfo($file['name'], PATHINFO_EXTENSION));

if (!in_array($extension, $allowedExtensions)) {
    echo json_encode(['error' => 'Unsupported image format. Allowed: JPG, PNG, WEBP']);
    exit;
}

if ($file['size'] > 15 * 1024 * 1024) {
    http_response_code(422);
    echo json_encode(['error' => '背景图片不能超过 15 MB']);
    exit;
}

$dimensions = @getimagesize($file['tmp_name']);
$mimeExtensions = [IMAGETYPE_JPEG => 'jpg', IMAGETYPE_PNG => 'png', IMAGETYPE_WEBP => 'webp'];
if (!$dimensions || !isset($mimeExtensions[$dimensions[2]])) {
    http_response_code(422);
    echo json_encode(['error' => '背景文件内容不是有效的 JPG、PNG 或 WEBP 图片']);
    exit;
}
$extension = $mimeExtensions[$dimensions[2]];
$width = (int)$dimensions[0];
$height = (int)$dimensions[1];
$shortEdge = min($width, $height);
if ($shortEdge < 720) {
    http_response_code(422);
    echo json_encode(['error' => "背景分辨率过低（{$width}×{$height}），短边至少需要 720 像素"]);
    exit;
}
if (max($width, $height) > 12000 || $width * $height > 40000000) {
    http_response_code(422);
    echo json_encode(['error' => '背景图片超过限制：最大 12000 像素、4000 万像素']);
    exit;
}
$qualityWarning = '';
if ($shortEdge < 1080) {
    $qualityWarning = "背景短边为 {$shortEdge} 像素，放大后可能略软；建议使用短边 1080 像素及以上的背景。";
}
$aspectRatio = $width / max(1, $height);
if ($aspectRatio < 0.6 || $aspectRatio > 2.2) {
    $qualityWarning = trim($qualityWarning . ' 背景比例较极端，合成时可能会大幅裁切。');
}

$targetDir = realpath(__DIR__ . '/../data/templates');
if (!$targetDir) {
    $targetDir = __DIR__ . '/../data/templates';
    if (!is_dir($targetDir)) {
        mkdir($targetDir, 0777, true);
    }
}

$cleanName = preg_replace('/[^a-zA-Z0-9_\-]/', '_', pathinfo($file['name'], PATHINFO_FILENAME));
$newFilename = 'custom_' . time() . '_' . substr(md5(uniqid()), 0, 6) . '.' . $extension;
$targetPath = $targetDir . DIRECTORY_SEPARATOR . $newFilename;

if (move_uploaded_file($file['tmp_name'], $targetPath)) {
    echo json_encode([
        'success' => true,
        'filename' => $newFilename,
        'path' => 'data/templates/' . $newFilename,
        'name' => $cleanName,
        'url' => '../data/templates/' . $newFilename,
        'quality' => [
            'size' => [$width, $height],
            'warning' => $qualityWarning,
        ],
    ]);
} else {
    echo json_encode(['error' => 'Failed to save template']);
}
