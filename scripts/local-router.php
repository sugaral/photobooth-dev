<?php

// Private runtime and source paths must not be served by the development server.
$path = rawurldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');

// The kiosk HTML directly references a small set of browser-ready vendor
// assets from node_modules. Keep the rest of node_modules private.
$allowedVendorAsset = '~^/node_modules/(?:jquery/dist/|normalize\.css/|@fortawesome/fontawesome-free/(?:css|webfonts)/|material-icons/(?:css|iconfont)/|photoswipe/dist/|socket\.io-client/dist/)[^?]+\.(?:css|js|woff2?|ttf|eot|svg|map)$~i';
$isAllowedVendorAsset = (bool) preg_match($allowedVendorAsset, $path);

$blockedDirectories = '~(?:^|/)(?:\.[^/]*|bin|config|lib|src|scripts|tools|vendor|models|var|node_modules|\.runtime|\.venv-ai|tmp|output|packages|data/(?:tmp|print|qrcodes|test|thumbs|config|cache))(?:/|$)~i';
if (!$isAllowedVendorAsset && preg_match($blockedDirectories, $path)) {
    http_response_code(404);
    exit;
}

$blockedFiles = '~^/(?:composer\.(?:json|lock)|package(?:-lock)?\.json|.*\.(?:bat|ps1|py|md|log|ini|lock|sqlite|db))$~i';
if (preg_match($blockedFiles, $path)) {
    http_response_code(404);
    exit;
}

// data/images is reachable for the kiosk's own result canvas. Phones must use
// photo.php + api/download.php with a signed token, never the raw directory.
if (str_starts_with($path, '/data/images/')) {
    $client = (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? '');
    $client = trim(explode(',', $client)[0]);
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    $loopback = ['127.0.0.1', '::1'];
    if (!in_array($remote, $loopback, true) && in_array($client, $loopback, true)) {
        // A remote client must not be able to spoof X-Forwarded-For.
        $client = $remote;
    }
    if (!in_array($client, $loopback, true)) {
        http_response_code(404);
        exit;
    }
}

// data/images is intentionally reachable so the result page and QR landing
// page can display photos. Everything else under data/ is private.
if (preg_match('~^/data/(?!images/)[^/]+$~i', $path)) {
    http_response_code(404);
    exit;
}

return false;
