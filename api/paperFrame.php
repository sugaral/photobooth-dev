<?php
declare(strict_types=1);

// The original paper scans stay intact. The same transparent overlay is used
// for the on-screen proof and the final canvas, including the ribbon cutout.
$windows = [
    'journal' => 'M226 111 L843 146 L825 451 Q753 456 781 492 L812 499 L784 902 L147 861 Z',
    'friends' => 'M390 138 L807 138 L807 627 Q721 610 668 679 L622 703 L559 675 L519 716 L473 690 L336 708 L229 727 L211 690 L211 428 L232 384 L209 303 L209 237 Q355 220 390 138 Z',
    'picnic' => 'M98 249 Q98 230 117 230 H873 Q892 230 892 249 V772 Q892 791 873 791 H117 Q98 791 98 772 Z',
    'winter' => 'M66 206 H568 V603 H66 Z',
];
$key = (string) ($_GET['art'] ?? '');
if (!isset($windows[$key])) {
    http_response_code(404);
    exit;
}
$wide = ($_GET['wide'] ?? '') === '1';
// Landscape uses independent apertures. Rotate only the paper textures,
// keeping illustrations, hand lettering and the fir tree upright.
$rotate = $wide && in_array($key, ['journal','picnic'], true);
$landscape = [
    'friends' => 'M196 158 H810 V650 Q720 611 644 699 L588 714 L530 673 L488 724 L398 706 L310 728 H196 Z',
    'winter' => 'M54 119 H719 V876 H54 Z',
];
$hole = $wide && isset($landscape[$key]) ? $landscape[$key] : $windows[$key];
$file = dirname(__DIR__) . '/resources/img/frames/paper-' . $key . '.jpg';
$art = base64_encode(file_get_contents($file));
header('Content-Type: image/svg+xml');
header('Cache-Control: public, max-age=86400');
header('X-Content-Type-Options: nosniff');
?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 1000 1000" width="1600" height="1600" preserveAspectRatio="none">
  <defs><clipPath id="paper"><path clip-rule="evenodd" d="M0 0H1000V1000H0Z <?= $hole ?>"/></clipPath></defs>
  <g transform="<?= $rotate ? 'rotate(-90 500 500)' : 'translate(0 0)' ?>">
  <g clip-path="url(#paper)">
    <image width="1000" height="1000" preserveAspectRatio="none" xlink:href="data:image/jpeg;base64,<?= $art ?>"/>
  </g>
  <?php if ($wide && $key === 'winter'): ?>
  <path d="<?= $hole ?>" stroke="#f4e5cb" stroke-width="25" fill="none"/>
  <?php endif; ?>
  <path d="<?= $hole ?>" stroke="#684426" stroke-opacity=".32" stroke-width="2" fill="none"/>
  </g>
</svg>
