<?php

require_once __DIR__ . '/../lib/boot.php';

header('Content-Type: application/json');

$templates = [];

$portraits = require __DIR__ . '/../resources/catalog/portrait-scenes.php';
foreach ($portraits as $file => $name) {
    $templates[] = [
        'id' => $file, 'name' => $name,
        'thumbnail' => 'resources/img/half-thumbs/' . $file,
        'path' => 'resources/img/templates/' . $file,
        'type' => 'builtin', 'portrait' => true
    ];
}

// Built-in special templates
$templates[] = [
    'id' => 'transparent',
    'name' => '透明背景 (PNG)',
    'thumbnail' => 'resources/img/templates/transparent.png',
    'path' => 'transparent',
    'type' => 'builtin'
];
$templates[] = [
    'id' => 'white',
    'name' => '纯白背景 (推荐)',
    'thumbnail' => 'resources/img/templates/white.jpg',
    'path' => 'resources/img/templates/white.jpg',
    'type' => 'builtin'
];

$builtinDir = realpath(__DIR__ . '/../resources/img/templates');
if ($builtinDir && is_dir($builtinDir)) {
    $files = scandir($builtinDir);
    $friendlyNames = [
        'scene_paris_cafe.jpg' => '巴黎咖啡馆',
        'scene_sakura_kyoto.jpg' => '京都樱花巷',
        'scene_minimal_gallery.jpg' => '极简美术馆',
        'scene_neon_tokyo.jpg' => '东京霓虹夜',
        'scene_tropical_coast.jpg' => '海滨日落湾',
        'scene_nordic_forest.jpg' => '北欧雾森林',
        'scene_vintage_library.jpg' => '复古暖书屋',
        'scene_iceland_aurora.jpg' => '冰岛极光夜',
        'scene_sea_terrace_half.jpg' => '海景露台（半身）',
        'scene_sunlit_loft_half.jpg' => '暖阳白纱（半身）',
        'scene_glasshouse_half.jpg' => '植物花房（半身）',
        'scene_rooftop_dusk_half.jpg' => '暮色天台（半身）',
        'scene_european_street_full.jpg' => '欧式长街（全身）',
        'scene_modern_atrium_full.jpg' => '美术中庭（全身）',
        'scene_autumn_park_full.jpg' => '金秋银杏（全身）',
        'scene_studio_cyc_full.jpg' => '光影影棚（全身）',
    ];

    foreach ($files as $file) {
        if (isset($portraits[$file]) || $file === 'white.jpg' || $file === '.' || $file === '..' || $file === 'transparent.png' || $file === 'icon_natural.png') {
            continue;
        }
        $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
        if (in_array($ext, ['jpg', 'jpeg', 'png', 'webp'])) {
            $name = isset($friendlyNames[$file]) ? $friendlyNames[$file] : pathinfo($file, PATHINFO_FILENAME);
            $templates[] = [
                'id' => $file,
                'name' => $name,
                'thumbnail' => 'resources/img/templates/' . $file,
                'path' => 'resources/img/templates/' . $file,
                'type' => 'builtin'
            ];
        }
    }
}

// User custom uploaded templates
$customDir = realpath(__DIR__ . '/../data/templates');
if ($customDir && is_dir($customDir)) {
    $files = scandir($customDir);
    foreach ($files as $file) {
        if ($file === '.' || $file === '..') {
            continue;
        }
        $ext = strtolower(pathinfo($file, PATHINFO_EXTENSION));
        if (in_array($ext, ['jpg', 'jpeg', 'png', 'webp'])) {
            $templates[] = [
                'id' => $file,
                'name' => '自定义: ' . pathinfo($file, PATHINFO_FILENAME),
                'thumbnail' => 'data/templates/' . $file,
                'path' => 'data/templates/' . $file,
                'type' => 'custom'
            ];
        }
    }
}

echo json_encode(['success' => true, 'templates' => $templates]);
