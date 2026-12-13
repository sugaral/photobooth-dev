<?php

require_once __DIR__ . '/../lib/boot.php';

use Photobooth\Service\ConfigurationService;
use Photobooth\Utility\PathUtility;

header('Content-Type: application/json; charset=utf-8');

function detectSystemCpuCount(): int
{
    $candidates = [
        getenv('NUMBER_OF_PROCESSORS'),
        $_SERVER['NUMBER_OF_PROCESSORS'] ?? null,
    ];
    foreach ($candidates as $val) {
        if ($val !== false && $val !== null && is_numeric($val) && (int)$val > 0) {
            return max(1, min(256, (int)$val));
        }
    }
    if (is_readable('/proc/cpuinfo')) {
        $cpuinfo = @file_get_contents('/proc/cpuinfo');
        if ($cpuinfo !== false) {
            $count = substr_count($cpuinfo, 'processor');
            if ($count > 0) {
                return max(1, min(256, $count));
            }
        }
    }
    if (DIRECTORY_SEPARATOR !== '\\' && function_exists('shell_exec')) {
        $nproc = @shell_exec('nproc 2>/dev/null');
        if (is_string($nproc) && is_numeric(trim($nproc)) && (int)trim($nproc) > 0) {
            return max(1, min(256, (int)trim($nproc)));
        }
    }
    return 8;
}

function snapCpuUsagePercent($value): int
{
    if (!is_numeric($value)) {
        return 80;
    }
    $val = (float)$value;
    if ($val <= 30.0) {
        return 20;
    }
    if ($val <= 50.0) {
        return 40;
    }
    if ($val <= 70.0) {
        return 60;
    }
    if ($val <= 90.0) {
        return 80;
    }
    return 100;
}

function threadsForUsagePercent(int $percent, int $maxThreads): int
{
    $maxThreads = max(1, $maxThreads);
    $tier = snapCpuUsagePercent($percent);
    if ($tier >= 100) {
        return $maxThreads;
    }
    return max(1, min($maxThreads, (int)floor(($maxThreads * $tier + 50) / 100)));
}

function inferUsagePercentFromThreads(int $threads, int $maxThreads): int
{
    $maxThreads = max(1, $maxThreads);
    $threads = max(1, $threads);
    return snapCpuUsagePercent(($threads / $maxThreads) * 100.0);
}

$serviceBaseUrl = rtrim((string)($config['rembg']['service_url'] ?? 'http://127.0.0.1:8001'), '/');
$deviceEndpoint = $serviceBaseUrl . '/device';

// 1. GET: 获取当前配置与运行时计算设备与 CPU 线程数
if ($_SERVER['REQUEST_METHOD'] === 'GET') {
    $maxThreads = detectSystemCpuCount();
    $configuredGpuMode = (string)($config['rembg']['gpu_mode'] ?? 'auto');
    if ($configuredGpuMode === 'gpu') $configuredGpuMode = 'auto';
    $configuredThreads = (int)($config['rembg']['cpu_threads'] ?? 0);
    $rawConfiguredPct = (int)($config['rembg']['cpu_usage_percent'] ?? 0);
    $configuredUsagePercent = $rawConfiguredPct > 0
        ? snapCpuUsagePercent($rawConfiguredPct)
        : ($configuredThreads > 0 ? inferUsagePercentFromThreads($configuredThreads, $maxThreads) : 80);
    $configuredEngine = (string)($config['rembg']['engine'] ?? 'rmbg14');
    $configuredRelightModel = (string)($config['rembg']['relight_model'] ?? 'dpr_lightweight');
    $configuredCpuDisableRelight = !empty($config['rembg']['cpu_disable_relight']);
    $liveDevice = $configuredGpuMode;
    $liveThreads = threadsForUsagePercent($configuredUsagePercent, $maxThreads);
    $liveUsagePercent = $configuredUsagePercent;
    $isGpuActive = false;
    $sessionInitialized = false;
    $gpuName = '';
    $serviceOnline = false;

    // 探测 Python 服务运行时状态
    $ctx = stream_context_create([
        'http' => [
            'timeout' => 0.8,
            'ignore_errors' => true,
        ]
    ]);
    $resp = @file_get_contents($deviceEndpoint, false, $ctx);
    if ($resp !== false) {
        $json = json_decode($resp, true);
        if (is_array($json) && ($json['status'] ?? '') === 'ok' && !empty($json['success'])) {
            $liveDevice = $json['device'] ?? $liveDevice;
            $maxThreads = max(1, (int)($json['max_threads'] ?? $maxThreads));
            $liveThreads = max(1, min($maxThreads, (int)($json['threads'] ?? threadsForUsagePercent($configuredUsagePercent, $maxThreads))));
            $liveUsagePercent = isset($json['cpu_usage_percent'])
                ? snapCpuUsagePercent($json['cpu_usage_percent'])
                : inferUsagePercentFromThreads($liveThreads, $maxThreads);
            $gpuName = $json['gpu_name'] ?? $gpuName;
            $isGpuActive = !empty($json['is_gpu_active']);
            $sessionInitialized = !empty($json['session_initialized']);
            $serviceOnline = true;
        }
    }

    if ($rawConfiguredPct <= 0 && $configuredThreads > 0) {
        $configuredUsagePercent = inferUsagePercentFromThreads($configuredThreads, $maxThreads);
    }
    $effectiveThreads = threadsForUsagePercent($configuredUsagePercent, $maxThreads);

    echo json_encode([
        'success' => true,
        'gpu_mode' => $configuredGpuMode,
        'cpu_usage_percent' => $configuredUsagePercent,
        'live_cpu_usage_percent' => $liveUsagePercent,
        'threads' => $effectiveThreads,
        'engine' => $configuredEngine,
        'relight_model' => $configuredRelightModel,
        'cpu_disable_relight' => $configuredCpuDisableRelight,
        'live_device' => $liveDevice,
        'is_gpu_active' => $isGpuActive,
        'session_initialized' => $sessionInitialized,
        'gpu_name' => $gpuName,
        'live_threads' => $liveThreads,
        'max_threads' => $maxThreads,
        'service_online' => $serviceOnline,
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

// 2. POST: 更新计算设备(GPU/CPU)与 CPU 占用档位并即时生效
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    $inputData = [];
    $rawInput = file_get_contents('php://input');
    if (!empty($rawInput)) {
        $decoded = json_decode($rawInput, true);
        if (is_array($decoded)) {
            $inputData = $decoded;
        }
    }
    if (empty($inputData)) {
        $inputData = $_POST;
    }

    $maxThreads = detectSystemCpuCount();
    $rawGpuMode = $inputData['gpu_mode'] ?? $inputData['device'] ?? null;
    $gpuMode = null;
    if ($rawGpuMode !== null) {
        $gpuMode = strtolower(trim((string)$rawGpuMode));
        if ($gpuMode === 'gpu') $gpuMode = 'auto';
        if (!in_array($gpuMode, ['auto', 'cpu', 'cuda', 'directml'], true)) {
            http_response_code(422);
            echo json_encode(['success' => false, 'error' => '不支持的推理设备']);
            exit;
        }
    }

    $cpuUsagePercent = isset($inputData['cpu_usage_percent'])
        ? snapCpuUsagePercent($inputData['cpu_usage_percent'])
        : null;
    $threads = isset($inputData['threads']) ? max(1, min($maxThreads, (int)$inputData['threads'])) : null;
    if ($cpuUsagePercent !== null) {
        $threads = threadsForUsagePercent($cpuUsagePercent, $maxThreads);
    } elseif ($threads !== null) {
        $cpuUsagePercent = inferUsagePercentFromThreads($threads, $maxThreads);
    }
    $engine = isset($inputData['engine']) ? strtolower(trim((string)$inputData['engine'])) : null;
    if ($engine !== null && !in_array($engine, ['birefnet', 'rmbg2', 'rmbg14'], true)) {
        http_response_code(422);
        echo json_encode(['success' => false, 'error' => '不支持的抠图模型']);
        exit;
    }
    $relightModel = isset($inputData['relight_model']) ? strtolower(trim((string)$inputData['relight_model'])) : null;
    if ($relightModel !== null && !in_array($relightModel, ['dpr_lightweight', 'lbm_relighting', 'ic_light'], true)) {
        http_response_code(422);
        echo json_encode(['success' => false, 'error' => '不支持的光影重建模型']);
        exit;
    }
    $cpuDisableRelight = null;
    if (array_key_exists('cpu_disable_relight', $inputData)) {
        $parsedBool = filter_var($inputData['cpu_disable_relight'], FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);
        $cpuDisableRelight = ($parsedBool !== null) ? $parsedBool : !empty($inputData['cpu_disable_relight']);
    }

    // 2.1 写入持久化配置文件 config/my.config.inc.php
    $configUpdated = false;
    $previousConfig = null;
    try {
        $configFile = PathUtility::getAbsolutePath('config/my.config.inc.php');
        if (file_exists($configFile)) {
            $userConfig = require $configFile;
            if (is_array($userConfig)) {
                $previousConfig = $userConfig;
                if (!isset($userConfig['rembg']) || !is_array($userConfig['rembg'])) {
                    $userConfig['rembg'] = [];
                }
                if ($gpuMode !== null) {
                    $userConfig['rembg']['gpu_mode'] = $gpuMode;
                }
                if ($cpuUsagePercent !== null) {
                    $userConfig['rembg']['cpu_usage_percent'] = $cpuUsagePercent;
                }
                if ($threads !== null) {
                    $userConfig['rembg']['cpu_threads'] = $threads;
                }
                if ($engine !== null) {
                    $userConfig['rembg']['engine'] = $engine;
                }
                if ($relightModel !== null) {
                    $userConfig['rembg']['relight_model'] = $relightModel;
                }
                if ($cpuDisableRelight !== null) {
                    $userConfig['rembg']['cpu_disable_relight'] = $cpuDisableRelight;
                }
                $configService = ConfigurationService::getInstance();
                $configService->update($userConfig);
                $configUpdated = true;
            }
        }
    } catch (\Throwable $e) {
        $configFile = PathUtility::getAbsolutePath('config/my.config.inc.php');
        if (file_exists($configFile)) {
            $content = file_get_contents($configFile);
            if ($gpuMode !== null) {
                if (preg_match("/(['\"]gpu_mode['\"]\s*=>\s*)['\"][^'\"]*['\"]/", $content)) {
                    $content = preg_replace("/(['\"]gpu_mode['\"]\s*=>\s*)['\"][^'\"]*['\"]/", "\${1}'{$gpuMode}'", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'gpu_mode' => '{$gpuMode}',", $content);
                }
            }
            if ($cpuUsagePercent !== null) {
                if (preg_match("/(['\"]cpu_usage_percent['\"]\s*=>\s*)\d+/", $content)) {
                    $content = preg_replace("/(['\"]cpu_usage_percent['\"]\s*=>\s*)\d+/", "\${1}{$cpuUsagePercent}", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'cpu_usage_percent' => {$cpuUsagePercent},", $content);
                }
            }
            if ($threads !== null) {
                if (preg_match("/(['\"]cpu_threads['\"]\s*=>\s*)\d+/", $content)) {
                    $content = preg_replace("/(['\"]cpu_threads['\"]\s*=>\s*)\d+/", "\${1}{$threads}", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'cpu_threads' => {$threads},", $content);
                }
            }
            if ($engine !== null) {
                if (preg_match("/(['\"]engine['\"]\s*=>\s*)['\"][^'\"]*['\"]/", $content)) {
                    $content = preg_replace("/(['\"]engine['\"]\s*=>\s*)['\"][^'\"]*['\"]/", "\${1}'{$engine}'", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'engine' => '{$engine}',", $content);
                }
            }
            if ($relightModel !== null) {
                if (preg_match("/(['\"]relight_model['\"]\s*=>\s*)['\"][^'\"]*['\"]/", $content)) {
                    $content = preg_replace("/(['\"]relight_model['\"]\s*=>\s*)['\"][^'\"]*['\"]/", "\${1}'{$relightModel}'", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'relight_model' => '{$relightModel}',", $content);
                }
            }
            if ($cpuDisableRelight !== null) {
                $boolLiteral = $cpuDisableRelight ? 'true' : 'false';
                if (preg_match("/(['\"]cpu_disable_relight['\"]\s*=>\s*)(true|false)/i", $content)) {
                    $content = preg_replace("/(['\"]cpu_disable_relight['\"]\s*=>\s*)(true|false)/i", "\${1}{$boolLiteral}", $content);
                } else {
                    $content = preg_replace("/(['\"]rembg['\"]\s*=>\s*\[)/", "\${1}\n        'cpu_disable_relight' => {$boolLiteral},", $content);
                }
            }
            @file_put_contents($configFile, $content);
            $configUpdated = true;
        }
    }

    // 2.2 即时热更新 Python AI 微服务（0延迟生效，无需重启进程）
    $serviceUpdated = false;
    $serviceMessage = '';
    $postPayloadArr = [];
    if ($gpuMode !== null) {
        $postPayloadArr['device'] = $gpuMode;
    }
    if ($cpuUsagePercent !== null) {
        $postPayloadArr['cpu_usage_percent'] = $cpuUsagePercent;
    }
    if ($threads !== null) {
        $postPayloadArr['threads'] = $threads;
    }
    if ($relightModel !== null) {
        $postPayloadArr['relight_model'] = $relightModel;
    }

    if (!empty($postPayloadArr)) {
        $postPayload = json_encode($postPayloadArr);
        $ctx = stream_context_create([
            'http' => [
                'method' => 'POST',
                'header' => "Content-Type: application/json\r\nContent-Length: " . strlen($postPayload) . "\r\n",
                'content' => $postPayload,
                'timeout' => 3.0,
                'ignore_errors' => true,
            ]
        ]);
        $resp = @file_get_contents($deviceEndpoint, false, $ctx);
        if ($resp !== false) {
            $json = json_decode($resp, true);
            if (is_array($json) && !empty($json['success'])) {
                $serviceUpdated = true;
                $serviceMessage = $json['message'] ?? '';
                if (isset($json['max_threads'])) {
                    $maxThreads = max(1, (int)$json['max_threads']);
                }
                if (isset($json['threads'])) {
                    $threads = max(1, min($maxThreads, (int)$json['threads']));
                }
                if (isset($json['cpu_usage_percent'])) {
                    $cpuUsagePercent = snapCpuUsagePercent($json['cpu_usage_percent']);
                }
            }
        }
    }

    if (!$serviceMessage || ($relightModel !== null && $gpuMode === null && $threads === null && $cpuUsagePercent === null)) {
        if (in_array($gpuMode, ['cuda', 'directml'], true)) {
            $serviceMessage = '所选 GPU provider 当前不可用，未切换设备';
        } elseif ($cpuUsagePercent !== null && $threads !== null) {
            $serviceMessage = "AI 推理已切换为 {$cpuUsagePercent}% 占用（自动分配 {$threads} / {$maxThreads} 线程）";
        } elseif ($threads !== null) {
            $serviceMessage = "AI抠图已即时切换为 CPU {$threads} 核心并行计算";
        } elseif ($relightModel !== null) {
            $modelLabels = [
                'dpr_lightweight' => 'CPU 轻量重打光 (DPR)',
                'lbm_relighting' => 'LBM Relighting',
                'ic_light' => 'IC-Light',
            ];
            $label = $modelLabels[$relightModel] ?? $relightModel;
            $serviceMessage = "光影重建模型已切换为 {$label} 并即时生效";
        } else {
            $serviceMessage = 'AI抠图配置已更新';
        }
    }

    // An explicit GPU selection is valid only when the resident service
    // acknowledges the provider. Restore the previous file if the runtime
    // rejected it, so the next restart cannot silently use another device.
    if (in_array($gpuMode, ['cuda', 'directml'], true) && !$serviceUpdated) {
        if (is_array($previousConfig)) {
            try {
                ConfigurationService::getInstance()->update($previousConfig);
                $configUpdated = false;
            } catch (\Throwable $e) {
                // Keep the original error response; no alternate device is used.
            }
        }
        http_response_code(422);
    }

    $applied = $serviceUpdated || ($gpuMode === null && $configUpdated);
    echo json_encode([
        'success' => $applied,
        'gpu_mode' => $gpuMode,
        'cpu_usage_percent' => $cpuUsagePercent,
        'threads' => $threads,
        'max_threads' => $maxThreads,
        'engine' => $engine,
        'relight_model' => $relightModel,
        'cpu_disable_relight' => $cpuDisableRelight,
        'config_updated' => $configUpdated,
        'service_updated' => $serviceUpdated,
        'applied' => $applied,
        'message' => $serviceMessage,
    ], JSON_UNESCAPED_UNICODE);
    exit;
}

http_response_code(405);
echo json_encode(['error' => 'Method Not Allowed']);
