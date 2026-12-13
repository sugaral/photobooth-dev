<?php

/** @var array $config */

use Photobooth\Enum\FolderEnum;
use Photobooth\Utility\HotspotUtility;
use Photobooth\Utility\ImageTokenUtility;

require_once __DIR__ . '/../lib/boot.php';

HotspotUtility::ensureStarted($config);

$image = (isset($_GET['image']) && $_GET['image']) != '' ? $_GET['image'] : false;
$forceDownload = !isset($_GET['inline']) || $_GET['inline'] !== '1';
if ($image) {
    $basename = basename($image);
    if ($basename === '' || !preg_match('/^[A-Za-z0-9._-]+$/', $basename)) {
        http_response_code(400);
        echo 'Invalid image name.';
        exit();
    }
    $token = (string) ($_GET['t'] ?? '');
    $isLocal = function_exists('photoboothIsLoopbackRequest') ? photoboothIsLoopbackRequest() : in_array((string) ($_SERVER['REMOTE_ADDR'] ?? ''), ['127.0.0.1', '::1'], true);
    if (!$isLocal && $token === '') {
        http_response_code(403);
        echo 'Image token required.';
        exit();
    }
    if ($token !== '' && !ImageTokenUtility::verify($basename, $token)) {
        http_response_code(403);
        echo 'Invalid image token.';
        exit();
    }

    $path = FolderEnum::IMAGES->absolute() . DIRECTORY_SEPARATOR . $basename;

    if (!is_file($path)) {
        http_response_code(404);
        echo htmlspecialchars((string) $image, ENT_QUOTES, 'UTF-8') . ' does not exist.';
        exit();
    }

    try {
        $pathinfo = pathinfo($path);

        if (!isset($pathinfo['extension'])) {
            throw new \Exception('Extension not found!');
        }
        $extension = $pathinfo['extension'];
        if ($config['download']['thumbs'] && !$forceDownload && $extension !== 'mp4' && $extension !== 'gif') {
            $thumb = FolderEnum::THUMBS->absolute() . DIRECTORY_SEPARATOR . $image;
            if (is_file($thumb)) {
                $path = $thumb;
            }
        }

        $contentType = match (strtolower((string) $extension)) {
            'png' => 'image/png',
            'gif' => 'image/gif',
            'webm' => 'video/webm',
            'mov' => 'video/quicktime',
            'mp4' => 'video/mp4',
            default => 'image/jpeg',
        };

        header('Content-Type: ' . $contentType);
        header('Content-Length: ' . filesize($path));
        header('Content-Disposition: ' . ($forceDownload ? 'attachment' : 'inline') . '; filename="photobooth-' . $image . '"');
        echo file_get_contents($path);
    } catch (\Exception $e) {
        http_response_code(500);
        echo 'Error downloading the file ' . $image;
        if ($config['dev']['loglevel'] > 1) {
            echo $e->getMessage();
        }
    }
} else {
    http_response_code(400);
    echo 'No image defined.';
}
exit();
