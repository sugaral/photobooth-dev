<?php

@set_time_limit(180);
require_once __DIR__ . '/../lib/boot.php';

use Photobooth\Service\LanguageService;

header('Content-Type: application/json');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') {
    http_response_code(405);
    echo json_encode(['error' => 'Method Not Allowed']);
    exit;
}

checkCsrfOrFail($_POST);

if (isset($config['rembg']['enabled']) && empty($config['rembg']['enabled'])) {
    http_response_code(403);
    echo json_encode([
        'success' => false,
        'error' => 'AI 抠图功能已在后台设置中关闭',
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

$filename = isset($_POST['file']) ? basename($_POST['file']) : '';
$template = isset($_POST['template']) ? trim($_POST['template']) : '';
$action = isset($_POST['action']) ? trim($_POST['action']) : 'apply'; // 'preview' or 'apply'

// SOTA AI matting engines:
// 1. 'birefnet' (BiRefNet-Portrait): 专为人像发丝优化，【最适合半身照、自拍照、大头贴】
// 2. 'rmbg2' (RMBG-2.0): 商业级通用高清稳定去底，【最适合全身照、站姿、多人合影、复杂服装】
$allowedEngines = ['birefnet', 'rmbg2', 'rmbg14'];
$engineAliases = [
    'birefnet-portrait' => 'birefnet',
    'birefnet_portrait' => 'birefnet',
    'rmbg-2.0' => 'rmbg2',
    'rmbg_2' => 'rmbg2',
    'bria-rmbg-2.0' => 'rmbg2',
    'rmbg-1.4' => 'rmbg14',
    'rmbg_14' => 'rmbg14',
    'bria-rmbg' => 'rmbg14',
    'bria_rmbg' => 'rmbg14',
    'cpu_fast' => 'rmbg14',
    'rembg' => 'birefnet',
    'feynobg' => 'rmbg2',
];
$configRembg = is_array($config['rembg'] ?? null) ? $config['rembg'] : [];
$configEngine = (string)($configRembg['engine'] ?? 'rmbg14');
if (isset($engineAliases[$configEngine])) {
    $configEngine = $engineAliases[$configEngine];
}
$rawRequested = isset($_POST['engine']) ? strtolower(trim((string)$_POST['engine'])) : $configEngine;
$requestedEngine = $engineAliases[$rawRequested] ?? $rawRequested;
if (!in_array($requestedEngine, $allowedEngines, true)) {
    $requestedEngine = in_array($configEngine, $allowedEngines, true) ? $configEngine : 'rmbg14';
}
$autoFallback = filter_var(
    $_POST['auto_fallback'] ?? ($configRembg['auto_fallback'] ?? true),
    FILTER_VALIDATE_BOOLEAN,
    FILTER_NULL_ON_FAILURE
);
$autoFallback = $autoFallback ?? true;
$serviceBaseUrl = rtrim((string)($configRembg['service_url'] ?? (function_exists('photoboothAiServiceBaseUrl') ? photoboothAiServiceBaseUrl($config ?? null) : 'http://127.0.0.1:8001')), '/');
$serviceParsed = parse_url($serviceBaseUrl);
$serviceHost = (string)($serviceParsed['host'] ?? '127.0.0.1');
$servicePort = isset($serviceParsed['port']) ? (int)$serviceParsed['port'] : 8001;
$serviceUrl = $serviceBaseUrl . '/process';
$connectTimeoutMs = max(100, (int)($configRembg['connect_timeout_ms'] ?? 3000));
$requestTimeoutMs = max($connectTimeoutMs, (int)($configRembg['request_timeout_ms'] ?? 150000));
$cmd = null;
$stderr = '';
$fallbackUsed = false;
$fallbackReason = null;

$pythonExecutable = 'python';
$venvCandidates = [
    realpath(__DIR__ . '/../.venv-ai/Scripts/python.exe'),
    realpath(__DIR__ . '/../.venv-ai/bin/python'),
];
foreach ($venvCandidates as $cand) {
    if ($cand && file_exists($cand)) {
        $pythonExecutable = $cand;
        break;
    }
}

if (empty($filename)) {
    echo json_encode(['error' => 'No image specified']);
    exit;
}

$imagesDir = realpath(__DIR__ . '/../data/images');
$tmpDir = realpath(__DIR__ . '/../data/tmp');
if (!$tmpDir) {
    $tmpDir = __DIR__ . '/../data/tmp';
    if (!is_dir($tmpDir)) {
        mkdir($tmpDir, 0777, true);
    }
}

$inputPath = $imagesDir . DIRECTORY_SEPARATOR . $filename;
if (!file_exists($inputPath) && file_exists($tmpDir . DIRECTORY_SEPARATOR . $filename)) {
    // Check in tmpDir if already processed once
    $inputPath = $tmpDir . DIRECTORY_SEPARATOR . $filename;
}
if (!file_exists($inputPath)) {
    // The frontend rebuilds the camera photo name from a composite and assumes a .jpg
    // suffix, so fall back to the real extension of the original capture.
    $stem = pathinfo($filename, PATHINFO_FILENAME);
    foreach (['jpg', 'jpeg', 'png'] as $ext) {
        foreach ([$imagesDir, $tmpDir] as $dir) {
            $candidate = $dir . DIRECTORY_SEPARATOR . $stem . '.' . $ext;
            if (file_exists($candidate)) {
                $inputPath = $candidate;
                break 2;
            }
        }
    }
}
if (!file_exists($inputPath)) {
    echo json_encode(['error' => 'Original image not found: ' . $filename]);
    exit;
}

// Resolve template path
$templatePath = '';
if ($template !== '' && $template !== 'transparent') {
    // Check if absolute or relative
    $cand1 = realpath(__DIR__ . '/../' . ltrim($template, '/\\'));
    $cand2 = realpath(__DIR__ . '/../resources/img/templates/' . basename($template));
    $cand3 = realpath(__DIR__ . '/../data/templates/' . basename($template));
    if ($cand1 && file_exists($cand1)) {
        $templatePath = $cand1;
    } elseif ($cand2 && file_exists($cand2)) {
        $templatePath = $cand2;
    } elseif ($cand3 && file_exists($cand3)) {
        $templatePath = $cand3;
    }
    if ($templatePath === '') {
        http_response_code(422);
        echo json_encode(['error' => 'Template image not found'], JSON_UNESCAPED_SLASHES);
        exit;
    }
}

$ext = ($template === 'transparent') ? 'png' : 'jpg';
// Do not use time() alone: rapid template switching can otherwise reuse one
// filename and let concurrent requests overwrite each other's output.
try {
    $outputToken = date('YmdHis') . '_' . bin2hex(random_bytes(6));
} catch (Throwable $e) {
    $outputToken = date('YmdHis') . '_' . uniqid('', true);
}
$outFilename = pathinfo($filename, PATHINFO_FILENAME) . '_rembg_' . $outputToken . '.' . $ext;

if ($action === 'apply') {
    $outputPath = $imagesDir . DIRECTORY_SEPARATOR . $outFilename;
} else {
    $outputPath = $tmpDir . DIRECTORY_SEPARATOR . $outFilename;
}

$templateScale = isset($_POST['scale']) ? max(0.1, min(5.0, (float)$_POST['scale'])) : 1.0;
$offsetX = isset($_POST['offset_x']) ? (float)$_POST['offset_x'] : 0.0;
$offsetY = isset($_POST['offset_y']) ? (float)$_POST['offset_y'] : 0.0;
$personScale = isset($_POST['person_scale']) ? max(0.1, min(5.0, (float)$_POST['person_scale'])) : 1.0;
$personOffsetX = isset($_POST['person_offset_x']) ? (float)$_POST['person_offset_x'] : 0.0;
$personOffsetY = isset($_POST['person_offset_y']) ? (float)$_POST['person_offset_y'] : 0.0;

$allowedRelightModels = ['dpr_lightweight', 'lbm_relighting', 'ic_light'];
$configRelightModel = strtolower(trim((string)($configRembg['relight_model'] ?? 'dpr_lightweight')));
if (!in_array($configRelightModel, $allowedRelightModels, true)) {
    $configRelightModel = 'dpr_lightweight';
}
$requestedRelightModel = isset($_POST['relight_model']) ? strtolower(trim((string)$_POST['relight_model'])) : $configRelightModel;
if (!in_array($requestedRelightModel, $allowedRelightModels, true)) {
    $requestedRelightModel = $configRelightModel;
}
$relightEnabled = filter_var($_POST['relight'] ?? false, FILTER_VALIDATE_BOOLEAN);
$requestedDofMode = strtolower(trim((string)($_POST['dof_mode'] ?? ($configRembg['dof_mode'] ?? 'off'))));
$dofMode = in_array($requestedDofMode, ['off', 'natural', 'strong'], true) ? $requestedDofMode : 'off';
$requestedDetailMode = strtolower(trim((string)($_POST['detail_mode'] ?? ($configRembg['detail_mode'] ?? 'auto'))));
$detailMode = in_array($requestedDetailMode, ['off', 'soft', 'auto', 'crisp'], true) ? $requestedDetailMode : 'auto';
$minOutputWidth = max(320, min(7680, (int)($_POST['min_output_width'] ?? ($configRembg['min_output_width'] ?? 2560))));
$minOutputHeight = max(240, min(4320, (int)($_POST['min_output_height'] ?? ($configRembg['min_output_height'] ?? 1440))));
if ($template === '' || $template === 'transparent') {
    $relightEnabled = false;
}
if ($relightEnabled && $requestedRelightModel !== 'dpr_lightweight') {
    @set_time_limit(300);
    $requestTimeoutMs = max($requestTimeoutMs, 260000);
}

$serviceBaseUrl = rtrim((string)($configRembg['service_url'] ?? (function_exists('photoboothAiServiceBaseUrl') ? photoboothAiServiceBaseUrl($config ?? null) : 'http://127.0.0.1:8001')), '/');
$serviceParsed = parse_url($serviceBaseUrl);
$serviceHost = (string)($serviceParsed['host'] ?? '127.0.0.1');
$servicePort = isset($serviceParsed['port']) ? (int)$serviceParsed['port'] : 8001;
$serviceUrl = $serviceBaseUrl . '/process';
$postData = json_encode([
    'input' => $inputPath,
    'output' => $outputPath,
    'template' => ($template === 'transparent') ? 'transparent' : $templatePath,
    'engine' => $requestedEngine,
    'auto_fallback' => $autoFallback,
    'template_scale' => $templateScale,
    'offset_x' => $offsetX,
    'offset_y' => $offsetY,
    'person_scale' => $personScale,
    'person_offset_x' => $personOffsetX,
    'person_offset_y' => $personOffsetY,
    'relight' => $relightEnabled,
    'relight_model' => $requestedRelightModel,
    'dof_mode' => $dofMode,
    'detail_mode' => $detailMode,
    'min_output_width' => $minOutputWidth,
    'min_output_height' => $minOutputHeight,
], JSON_UNESCAPED_SLASHES);

if (function_exists('session_status') && session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
}

$resultJson = null;
$returnCode = 1;
$daemonListening = false;
$serviceError = null;

// 1. Try ultra-fast resident GPU microservice first (30ms - 80ms)
if (function_exists('curl_init')) {
    $ch = curl_init($serviceUrl);
    if ($ch) {
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        curl_setopt($ch, CURLOPT_POST, true);
        curl_setopt($ch, CURLOPT_POSTFIELDS, $postData);
        curl_setopt($ch, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
        curl_setopt($ch, CURLOPT_TIMEOUT_MS, $requestTimeoutMs);
        curl_setopt($ch, CURLOPT_CONNECTTIMEOUT_MS, $connectTimeoutMs);
        curl_setopt($ch, CURLOPT_NOSIGNAL, 1);
        $response = curl_exec($ch);
        $curlErr = curl_errno($ch);
        curl_close($ch);
        if (!$curlErr && $response) {
            $daemonListening = true;
            $parsed = json_decode($response, true);
            if ($parsed && !empty($parsed['success'])) {
                $resultJson = $parsed;
                $returnCode = 0;
            } elseif ($parsed && !empty($parsed['error'])) {
                $serviceError = (string)$parsed['error'];
            }
        } elseif ($curlErr === 28 /* CURLE_OPERATION_TIMEDOUT */) {
            $fpCheck = @fsockopen($serviceHost, $servicePort, $errno, $errstr, 0.2);
            if ($fpCheck) {
                fclose($fpCheck);
                $daemonListening = true;
                $serviceError = 'AI 抠图服务繁忙或超时，请稍后重试';
            }
        }
    }
}

// 2. Fallback to resident GPU service auto-startup (never spawn concurrent GPU CLI if daemon is already listening)
if ($returnCode !== 0 && !$daemonListening) {
    $daemonScript = realpath(__DIR__ . '/../bin/rembg_service.py');
    if ($daemonScript) {
        $fp = @fsockopen($serviceHost, $servicePort, $errno, $errstr, 0.15);
        if ($fp) {
            fclose($fp);
            $daemonListening = true;
        } else {
            // Awaken resident daemon
            if (strncasecmp(PHP_OS, 'WIN', 3) === 0) {
                $psCmd = sprintf('powershell -NoProfile -NonInteractive -Command "Start-Process \'%s\' -ArgumentList \'%s\',\'--port\',\'%d\' -WindowStyle Hidden"', addslashes($pythonExecutable), addslashes($daemonScript), $servicePort);
                @pclose(@popen('start "" /min ' . $psCmd, 'r'));
            } else {
                @exec(escapeshellarg($pythonExecutable) . ' ' . escapeshellarg($daemonScript) . ' --port ' . $servicePort . ' > /dev/null 2>&1 &');
            }

            // Wait up to 3.5s for resident service to become ready, avoiding dual GPU session thrashing
            for ($attempt = 0; $attempt < 7; $attempt++) {
                usleep(500000);
                $chReady = curl_init($serviceBaseUrl . '/ready');
                if ($chReady) {
                    curl_setopt($chReady, CURLOPT_RETURNTRANSFER, true);
                    curl_setopt($chReady, CURLOPT_TIMEOUT_MS, 500);
                    curl_setopt($chReady, CURLOPT_CONNECTTIMEOUT_MS, 400);
                    $readyResp = curl_exec($chReady);
                    $readyErr = curl_errno($chReady);
                    curl_close($chReady);
                    if (!$readyErr && $readyResp) {
                        $daemonListening = true;
                        // Resident service is up! Send request directly to resident daemon
                        $chProc = curl_init($serviceUrl);
                        if ($chProc) {
                            curl_setopt($chProc, CURLOPT_RETURNTRANSFER, true);
                            curl_setopt($chProc, CURLOPT_POST, true);
                            curl_setopt($chProc, CURLOPT_POSTFIELDS, $postData);
                            curl_setopt($chProc, CURLOPT_HTTPHEADER, ['Content-Type: application/json']);
                            curl_setopt($chProc, CURLOPT_TIMEOUT_MS, $requestTimeoutMs);
                            curl_setopt($chProc, CURLOPT_CONNECTTIMEOUT_MS, 2000);
                            curl_setopt($chProc, CURLOPT_NOSIGNAL, 1);
                            $response = curl_exec($chProc);
                            $curlErr = curl_errno($chProc);
                            curl_close($chProc);
                            if (!$curlErr && $response) {
                                $parsed = json_decode($response, true);
                                if ($parsed && !empty($parsed['success'])) {
                                    $resultJson = $parsed;
                                    $returnCode = 0;
                                    break;
                                } elseif ($parsed && !empty($parsed['error'])) {
                                    $serviceError = (string)$parsed['error'];
                                }
                            } elseif ($curlErr === 28) {
                                $serviceError = 'AI 抠图服务繁忙或超时，请稍后重试';
                            }
                        }
                        break;
                    }
                }
            }
        }
    }
}

// 3. Fallback to CLI runner ONLY when resident daemon is genuinely unreachable;
// if 8001 is already listening, launching another GPU Python process causes VRAM exhaustion & timeouts.
if ($returnCode !== 0 && !$daemonListening) {
    $fallbackUsed = $requestedEngine !== 'birefnet';
    $fallbackReason = $fallbackUsed ? 'matting_service_unavailable' : null;

    $runnerPath = realpath(__DIR__ . '/../bin/rembg_runner.py');
    if (!$runnerPath) {
        echo json_encode(['error' => 'rembg runner script missing']);
        exit;
    }

    $cmd = sprintf(
        '%s %s --input %s --output %s --engine %s%s',
        escapeshellarg($pythonExecutable),
        escapeshellarg($runnerPath),
        escapeshellarg($inputPath),
        escapeshellarg($outputPath),
        escapeshellarg($requestedEngine),
        $autoFallback ? '' : ' --no-fallback'
    );

    $configuredThreads = (int)($configRembg['cpu_threads'] ?? 4);
    if ($configuredThreads > 0) {
        $cmd .= ' --threads ' . $configuredThreads;
    }

    if ($template === 'transparent') {
        $cmd .= ' --template transparent';
    } elseif (!empty($templatePath)) {
        $cmd .= ' --template ' . escapeshellarg($templatePath);
    }
    $cmd .= sprintf(
        ' --scale %F --offset-x %F --offset-y %F --person-scale %F --person-offset-x %F --person-offset-y %F --dof-mode %s --detail-mode %s --min-output-width %d --min-output-height %d%s',
        $templateScale, $offsetX, $offsetY, $personScale, $personOffsetX, $personOffsetY,
        escapeshellarg($dofMode), escapeshellarg($detailMode), $minOutputWidth, $minOutputHeight,
        $relightEnabled ? (' --relight --relight-model ' . escapeshellarg($requestedRelightModel)) : ''
    );

    $descriptors = [
        1 => ['pipe', 'w'],
        2 => ['pipe', 'w']
    ];

    $process = proc_open($cmd, $descriptors, $pipes, dirname($runnerPath));
    if (!is_resource($process)) {
        echo json_encode(['error' => 'Failed to start cutout process']);
        exit;
    }

    $stdout = stream_get_contents($pipes[1]);
    $stderr = stream_get_contents($pipes[2]);
    fclose($pipes[1]);
    fclose($pipes[2]);
    $returnCode = proc_close($process);

    $resultJson = json_decode($stdout, true);
}

if ($returnCode === 0 && $resultJson && !empty($resultJson['success']) && is_file($outputPath) && filesize($outputPath) > 0) {
    // Generate thumbnail if Photobooth has image processor or thumbs directory
    $thumbsDir = realpath(__DIR__ . '/../data/thumbs');
    if ($thumbsDir && file_exists($outputPath)) {
        $thumbPath = $thumbsDir . DIRECTORY_SEPARATOR . $outFilename;
        // Simple downscale for thumbnail
        try {
            if ($ext === 'png') {
                $im = @imagecreatefrompng($outputPath);
            } else {
                $im = @imagecreatefromjpeg($outputPath);
            }
            if ($im) {
                $w = imagesx($im);
                $h = imagesy($im);
                $nw = 500;
                $nh = intval($h * ($nw / $w));
                $thumb = imagecreatetruecolor($nw, $nh);
                if ($ext === 'png') {
                    imagealphablending($thumb, false);
                    imagesavealpha($thumb, true);
                }
                imagecopyresampled($thumb, $im, 0, 0, 0, 0, $nw, $nh, $w, $h);
                if ($ext === 'png') {
                    imagepng($thumb, $thumbPath);
                } else {
                    imagejpeg($thumb, $thumbPath, 85);
                }
                imagedestroy($thumb);
                imagedestroy($im);
            }
        } catch (\Throwable $t) {
            // Ignore thumb generation error
        }
    }

    $metadata = [
        'requested_engine' => $requestedEngine,
        'used_engine' => (string)($resultJson['used_engine'] ?? $resultJson['engine'] ?? $requestedEngine),
        'engine_name' => (string)($resultJson['engine_name'] ?? ''),
        'fallback' => $fallbackUsed || !empty($resultJson['fallback']),
    ];
    if (!empty($resultJson['fallback_reason'])) {
        $metadata['fallback_reason'] = (string)$resultJson['fallback_reason'];
    }
    if (isset($resultJson['time_ms']) && is_numeric($resultJson['time_ms'])) {
        $metadata['time_ms'] = (float)$resultJson['time_ms'];
    }
    if (!empty($resultJson['relight']) && is_array($resultJson['relight'])) {
        $metadata['relight'] = $resultJson['relight'];
    }
    if (!empty($resultJson['quality']) && is_array($resultJson['quality'])) {
        $metadata['quality'] = $resultJson['quality'];
    }

    echo json_encode([
        'success' => true,
        'filename' => $outFilename,
        'file' => $outFilename,
        'url' => ($action === 'apply' ? 'data/images/' : 'data/tmp/') . $outFilename,
        'original' => $filename,
        'matting' => $metadata,
        'quality' => $resultJson['quality'] ?? null,
        'relight' => $resultJson['relight'] ?? null,
    ], JSON_UNESCAPED_SLASHES);
} else {
    $errorMsg = ($resultJson && isset($resultJson['error'])) ? (string)$resultJson['error'] : ($serviceError ?: ($stderr ?: 'Processing failed'));
    $errorResponse = ['error' => $errorMsg, 'requested_engine' => $requestedEngine];
    if ($autoFallback) {
        $errorResponse['auto_fallback'] = true;
    }
    echo json_encode($errorResponse, JSON_UNESCAPED_SLASHES);
}
