param(
    [ValidateSet('start', 'stop', 'restart', 'status')][string]$Action = 'start',
    [switch]$Force
)

$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 otherwise paints a download progress bar for each local probe.
$ProgressPreference = 'SilentlyContinue'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runDirectory = Join-Path $projectRoot 'var/run'
$logDirectory = Join-Path $projectRoot 'var/log'
$statePath = Join-Path $runDirectory 'local-services.json'
$aiPortPath = Join-Path $runDirectory 'ai-port.txt'
$webPortPath = Join-Path $runDirectory 'web-port.txt'
$php = Join-Path $projectRoot '.runtime/php/php.exe'
$python = Join-Path $projectRoot '.venv-ai/Scripts/python.exe'
$localPythonHome = Join-Path $projectRoot '.runtime/python'

function Get-SavedPort([string]$filePath, [int]$defaultPort) {
    if (Test-Path -LiteralPath $filePath) {
        $raw = (Get-Content -LiteralPath $filePath -Raw -ErrorAction SilentlyContinue)
        if ($raw -and $raw.Trim() -match '^\d+$') {
            return [int]$raw.Trim()
        }
    }
    return $defaultPort
}

function Test-PortBindable([string]$bindIp, [int]$port) {
    try {
        $ipObj = [System.Net.IPAddress]::Parse($bindIp)
        $listener = [System.Net.Sockets.TcpListener]::new($ipObj, $port)
        $listener.Server.ExclusiveAddressUse = $true
        $listener.Start()
        $listener.Stop()
        return $true
    } catch {
        return $false
    }
}

function Assert-FixedPortAvailable([string]$bindIp, [int]$port, [string]$serviceName) {
    if (Test-PortBindable $bindIp $port) {
        return
    }
    $listening = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($listening -and $listening.OwningProcess -gt 0) {
        $proc = Get-Process -Id $listening.OwningProcess -ErrorAction SilentlyContinue
        $procDesc = if ($proc) { "$($proc.ProcessName) (PID $($listening.OwningProcess))" } else { "PID $($listening.OwningProcess)" }
        throw "$serviceName 所需端口 $port 已被其他进程占用: $procDesc。请先关闭该进程后重试。"
    }
    throw "$serviceName 所需端口 $port 被 Windows 系统保留/禁用 (常见原因: WinNAT/Hyper-V/WSL2 动态端口保留区间覆盖了 $port)。请以管理员身份运行 PowerShell 执行 'net stop winnat; net start winnat' (或恢复 TCP 动态端口起始为 49152 并重启) 后再启动。"
}

function Test-Runtime($executable) {
    # Checking that python.exe exists is insufficient: a venv launcher can point
    # to a base Python installation that was moved or removed.
    $previousPreference = $ErrorActionPreference
    try {
        $ErrorActionPreference = 'Continue'
        $output = & $executable --version 2>&1
        $runtimeExitCode = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previousPreference
    }
    if ($runtimeExitCode -ne 0) {
        throw "Runtime check failed: $executable`n$($output -join [Environment]::NewLine)"
    }
}

function Get-ServiceFailure($process, $name, $errorLog) {
    if (!$process) { return $null }
    try {
        $process.Refresh()
        if ($process.HasExited) {
            $details = (Get-Content -LiteralPath $errorLog -Tail 15 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
            return "$name 服务已退出 (退出码 $($process.ExitCode))。日志文件: $errorLog`n$details"
        }
    } catch {}
    return $null
}

function Get-OwnedProcess($entry) {
    if (!$entry.id) { return $null }
    try {
        $process = Get-Process -Id $entry.id -ErrorAction SilentlyContinue
        if ($process -and !$process.HasExited) {
            if ($entry.started) {
                if ($process.StartTime.ToUniversalTime().ToString('o') -eq $entry.started) {
                    return $process
                }
            } else {
                return $process
            }
        }
    } catch {}
    return $null
}

function Stop-ServiceProcesses {
    $stoppedAny = $false
    # 1. 停止记录在 local-services.json 中的进程
    if (Test-Path -LiteralPath $statePath) {
        try {
            $raw = Get-Content -LiteralPath $statePath -Raw -ErrorAction SilentlyContinue
            if ($raw) {
                $state = $raw | ConvertFrom-Json -ErrorAction SilentlyContinue
                foreach ($entry in $state) {
                    if ($entry.id) {
                        $p = Get-OwnedProcess $entry
                        if ($p -and !$p.HasExited) {
                            try {
                                & taskkill.exe /PID $entry.id /T /F 2>&1 | Out-Null
                            } catch {
                                Stop-Process -Id $entry.id -Force -ErrorAction SilentlyContinue
                            }
                            Write-Host "已停止 $($entry.name) 服务 (PID $($entry.id))" -ForegroundColor Cyan
                            $stoppedAny = $true
                        }
                    }
                }
            }
        } catch {}
        Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue
    }

    # 2. 释放默认及动态端口上的残留 PHP/Python 进程
    $portsToFree = @([int]8000, [int]8001, (Get-SavedPort $webPortPath 8000), (Get-SavedPort $aiPortPath 8001)) | Select-Object -Unique
    foreach ($port in $portsToFree) {
        try {
            $conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
            foreach ($conn in $conns) {
                if ($conn.OwningProcess -and $conn.OwningProcess -gt 0) {
                    $proc = Get-Process -Id $conn.OwningProcess -ErrorAction SilentlyContinue
                    $belongs = $false
                    if ($proc) {
                        try {
                            $belongs = ($proc.Path -and $proc.Path -like "*$projectRoot*")
                        } catch {}
                    }
                    if ($proc -and ($proc.ProcessName -match 'php|python') -and $belongs) {
                        Write-Host "释放端口 $port 上的本机服务进程: $($proc.ProcessName) (PID $($conn.OwningProcess))..." -ForegroundColor Yellow
                        & taskkill.exe /PID $conn.OwningProcess /T /F 2>&1 | Out-Null
                        $stoppedAny = $true
                    }
                }
            }
        } catch {}
    }

    Remove-Item -LiteralPath $aiPortPath, $webPortPath -Force -ErrorAction SilentlyContinue

    # 3. 彻底清理所有属于当前项目路径的 python.exe 与 php.exe 残留孤儿进程
    try {
        $wmiProcs = Get-CimInstance Win32_Process | Where-Object {
            ($_.Name -match 'python|php') -and (
                ($_.ExecutablePath -and $_.ExecutablePath -like "*$projectRoot*") -or
                ($_.CommandLine -and $_.CommandLine -like "*$projectRoot*")
            )
        }
        foreach ($wp in $wmiProcs) {
            try {
                Write-Host "终止残留进程: $($wp.Name) (PID $($wp.ProcessId))..." -ForegroundColor Yellow
                & taskkill.exe /PID $wp.ProcessId /T /F 2>&1 | Out-Null
                $stoppedAny = $true
            } catch {
                Stop-Process -Id $wp.ProcessId -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}

    if ($stoppedAny) {
        Start-Sleep -Milliseconds 600
    }
    return $stoppedAny
}

function Get-PhotoboothWebStatus([int]$Port, [int]$TimeoutSec = 3) {
    # Exercise the actual PHP entry point without transferring the kiosk HTML.
    $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/" -Method Head -UseBasicParsing -TimeoutSec $TimeoutSec -ErrorAction Stop
    return [int]$response.StatusCode
}

function Get-PhotoboothReadiness([int]$AiPort, [int]$WebPort, [int]$TimeoutSec = 3) {
    $health = Invoke-RestMethod -Uri "http://127.0.0.1:$AiPort/ready" -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
    if ($health.status -ne 'ok') { throw "AI 服务尚未响应正常状态 (端口 $AiPort)" }
    $statusCode = Get-PhotoboothWebStatus -Port $WebPort -TimeoutSec $TimeoutSec
    if ($statusCode -ne 200) { throw "网页服务返回 HTTP $statusCode (端口 $WebPort)" }
    # Model warm-up runs on a background thread. The homepage can open immediately.
    return $health
}

function Get-PhotoboothAiMessage($Health) {
    if ($Health.warmup_error) { return "模型预热失败，请检查 var/log/ai.stdout.log。$($Health.warmup_error)" }
    if ($Health.warm -eq $false) { return '模型正在后台预热，首次使用 AI 功能可能需要稍候。' }
    return '服务已就绪'
}

# --- 处理 status ---
if ($Action -eq 'status') {
    $aiPort = Get-SavedPort $aiPortPath 8001
    $webPort = Get-SavedPort $webPortPath 8000
    $aiStatus = '未运行'
    $webStatus = '未运行'
    $aiHealth = '无法访问'
    $webHealth = '无法访问'

    if (Test-Path -LiteralPath $statePath) {
        try {
            $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
            foreach ($entry in $state) {
                $process = Get-OwnedProcess $entry
                if ($entry.name -eq 'AI' -and $process) {
                    $aiStatus = "运行中 (PID $($process.Id))"
                } elseif ($entry.name -eq 'Web' -and $process) {
                    $webStatus = "运行中 (PID $($process.Id))"
                }
            }
        } catch {}
    }

    try {
        $health = Invoke-RestMethod "http://127.0.0.1:$aiPort/ready" -TimeoutSec 2 -ErrorAction Stop
        if ($health.status -eq 'ok') { $aiHealth = Get-PhotoboothAiMessage $health }
    } catch {}

    try {
        if ((Get-PhotoboothWebStatus -Port $webPort) -eq 200) { $webHealth = '响应正常 (HTTP 200)' }
    } catch {}

    Write-Host "================ 服务状态 ================" -ForegroundColor Cyan
    Write-Host "  AI 引擎  (端口 $aiPort): $aiStatus [$aiHealth]"
    Write-Host "  Web 网页 (端口 $webPort): $webStatus [$webHealth]"
    Write-Host "==========================================" -ForegroundColor Cyan
    exit 0
}

# --- 处理 stop ---
if ($Action -eq 'stop') {
    Write-Host "正在停止 Photobooth 本地服务..." -ForegroundColor Cyan
    # The kiosk watchdog treats this file as its graceful-exit signal. Write it
    # before killing PHP, otherwise the watchdog restarts the service 2.5s later.
    $exitFlag = Join-Path $projectRoot 'admin_exit.flag'
    try { Set-Content -LiteralPath $exitFlag -Value (Get-Date -Format o) -Encoding UTF8 -Force } catch {}
    Start-Sleep -Seconds 2
    $stopped = Stop-ServiceProcesses
    try {
        $kioskProcs = Get-CimInstance Win32_Process | Where-Object {
            $_.Name -match 'PhotoboothKiosk' -and (
                ($_.ExecutablePath -and $_.ExecutablePath -like "*$projectRoot*") -or
                ($_.CommandLine -and $_.CommandLine -like "*$projectRoot*")
            )
        }
        foreach ($kp in $kioskProcs) {
            & taskkill.exe /PID $kp.ProcessId /T /F 2>&1 | Out-Null
            $stopped = $true
        }
    } catch {}
    if ($stopped) {
        Write-Host "Photobooth 服务已完全停止并释放端口。" -ForegroundColor Green
    } else {
        Write-Host "未发现正在运行的 Photobooth 服务进程。" -ForegroundColor Yellow
    }
    exit 0
}

# --- 处理 restart ---
if ($Action -eq 'restart') {
    Write-Host "正在重启 Photobooth 服务..." -ForegroundColor Cyan
    $exitFlag = Join-Path $projectRoot 'admin_exit.flag'
    if (Test-Path -LiteralPath $exitFlag) { Remove-Item -LiteralPath $exitFlag -Force -ErrorAction SilentlyContinue }
    Stop-ServiceProcesses | Out-Null
    Start-Sleep -Seconds 1
    $Action = 'start'
}

# --- 处理 start ---
$startExitFlag = Join-Path $projectRoot 'admin_exit.flag'
if (Test-Path -LiteralPath $startExitFlag) { Remove-Item -LiteralPath $startExitFlag -Force -ErrorAction SilentlyContinue }
# 1. 检查是否已经处于正常运行状态
$activeWebPort = Get-SavedPort $webPortPath 8000
$activeAiPort = Get-SavedPort $aiPortPath 8001
$activeHealth = $null
try {
    $activeHealth = Get-PhotoboothReadiness -AiPort $activeAiPort -WebPort $activeWebPort
} catch { Write-Verbose $_.Exception.Message }
if ($activeHealth) {
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "[提示] Photobooth 服务已在正常运行中，无需重复启动。" -ForegroundColor Green
    Write-Host "  Photobooth 首页:  http://127.0.0.1:$activeWebPort/" -ForegroundColor Cyan
    Write-Host "  管理后台:         http://127.0.0.1:$activeWebPort/admin/" -ForegroundColor Cyan
    Write-Host "  AI 引擎接口:      http://127.0.0.1:$activeAiPort/ready" -ForegroundColor Cyan
    Write-Host "  AI 状态:          $(Get-PhotoboothAiMessage $activeHealth)" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "提示: 如需重启服务，可运行 .\restart.ps1" -ForegroundColor Yellow
    Write-Host "      如需停止服务，可运行 .\stop.ps1" -ForegroundColor Yellow
    exit 0
}

# 2. 如果端口被占用或有残留记录但服务不健康，自动清理残留
$prevWebPort = Get-SavedPort $webPortPath 8000
$prevAiPort = Get-SavedPort $aiPortPath 8001
$portCheck = @()
foreach ($p in (@(8000, 8001, $prevWebPort, $prevAiPort) | Select-Object -Unique)) {
    $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
    if ($c) { $portCheck += $c }
}
if ($portCheck.Count -gt 0 -or (Test-Path -LiteralPath $statePath)) {
    Write-Host "[提示] 检测到先前服务异常残留或端口占用，正在自动清理旧进程..." -ForegroundColor Yellow
    Stop-ServiceProcesses | Out-Null
}

# 固定使用项目默认端口 8000 (Web) 与 8001 (AI)
$aiPort = 8001
$webPort = 8000
Assert-FixedPortAvailable '127.0.0.1' $aiPort 'AI 引擎'
Assert-FixedPortAvailable '0.0.0.0' $webPort 'Web 服务'

# 3. 校验运行环境
foreach ($executable in @($php, $python)) {
    if (!(Test-Path -LiteralPath $executable)) { throw "缺少运行依赖: $executable" }
}

New-Item -ItemType Directory -Path $runDirectory, $logDirectory -Force | Out-Null
$env:PHOTOBOOTH_MODELS_DIR = Join-Path $projectRoot 'models'
$env:PHOTOBOOTH_FACE_MODELS_DIR = Join-Path $projectRoot 'models/faceswap'
$env:PATH = "$(Split-Path -Parent $python);$(Split-Path -Parent $php);$env:SystemRoot\System32;$env:SystemRoot\System32\WindowsPowerShell\v1.0;$env:PATH"
$env:PYTHONUNBUFFERED = '1'
$env:PYTHONUTF8 = '1'
$env:PHOTOBOOTH_AI_PORT = "$aiPort"
$env:PHOTOBOOTH_AI_URL = "http://127.0.0.1:$aiPort"
$env:PHOTOBOOTH_WEB_PORT = "$webPort"
[System.IO.File]::WriteAllText($aiPortPath, "$aiPort", (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText($webPortPath, "$webPort", (New-Object System.Text.UTF8Encoding($false)))

# Keep the existing AI packages, but use the project's own matching Python
# installation when supplied. This also repairs the path after moving the project.
$venvConfigPath = Join-Path $projectRoot '.venv-ai/pyvenv.cfg'
if (Test-Path -LiteralPath (Join-Path $localPythonHome 'python.exe')) {
    $venvConfig = Get-Content -LiteralPath $venvConfigPath -Raw
    $localVersion = (& (Join-Path $localPythonHome 'python.exe') --version) -replace '^Python ', ''
    if ($LASTEXITCODE -ne 0 -or $venvConfig -notmatch ('(?m)^version_info\s*=\s*' + [regex]::Escape($localVersion.Trim()) + '\s*$')) {
        throw 'The bundled Python version does not match .venv-ai/pyvenv.cfg. Restore the matching Python runtime.'
    }
    $updatedConfig = [regex]::Replace($venvConfig, '(?m)^home\s*=.*$', ('home = ' + $localPythonHome))
    if ($updatedConfig -ne $venvConfig) {
        [System.IO.File]::WriteAllText($venvConfigPath, $updatedConfig, (New-Object System.Text.UTF8Encoding($false)))
    }
}
Test-Runtime $python
Test-Runtime $php

$startedProcesses = @()
# Rotate previous logs instead of letting Start-Process truncate the only
# evidence of a crash. Keep one previous generation.
foreach ($logName in @('ai.stdout.log', 'ai.stderr.log', 'web.stdout.log', 'web.stderr.log', 'gateway.log')) {
    $logPath = Join-Path $logDirectory $logName
    if (Test-Path -LiteralPath $logPath) {
        $previous = Join-Path $logDirectory ($logName + '.previous')
        if (Test-Path -LiteralPath $previous) {
            Remove-Item -LiteralPath $previous -Force -ErrorAction SilentlyContinue
        }
        Move-Item -LiteralPath $logPath -Destination $previous -Force -ErrorAction SilentlyContinue
    }
}
try {
    Write-Host "正在启动 AI 抠图/换脸引擎 (端口 $aiPort)..." -ForegroundColor Cyan
    $ai = Start-Process -FilePath $python -ArgumentList '-u', 'bin/rembg_service.py', '--port', "$aiPort" -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory 'ai.stdout.log') -RedirectStandardError (Join-Path $logDirectory 'ai.stderr.log')
    $startedProcesses += $ai

    Write-Host "正在启动 Web 网页服务 (端口 $webPort)..." -ForegroundColor Cyan
    $gatewayScript = Join-Path $projectRoot 'bin/php_gateway.py'
    $web = Start-Process -FilePath $python -ArgumentList '-u', $gatewayScript, '--host', '0.0.0.0', '--port', "$webPort", '--workers', '4', '--php', $php, '--root', $projectRoot, '--router', 'scripts/local-router.php' -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logDirectory 'web.stdout.log') -RedirectStandardError (Join-Path $logDirectory 'web.stderr.log')
    $startedProcesses += $web

    $ready = $false
    $deadline = (Get-Date).AddSeconds(240)
    $nextNotice = (Get-Date).AddSeconds(15)
    $lastReadinessError = ''
    while ((Get-Date) -lt $deadline) {
        $failure = Get-ServiceFailure $ai 'AI' (Join-Path $logDirectory 'ai.stderr.log')
        if ($failure) { throw $failure }
        $failure = Get-ServiceFailure $web 'Web' (Join-Path $logDirectory 'web.stderr.log')
        if ($failure) { throw $failure }
        try {
            $health = Get-PhotoboothReadiness -AiPort $aiPort -WebPort $webPort -TimeoutSec 10
            $ready = $true
            break
        } catch {
            $lastReadinessError = $_.Exception.Message
            if ((Get-Date) -ge $nextNotice) {
                Write-Host "仍在等待本地服务启动。$lastReadinessError" -ForegroundColor Yellow
                $nextNotice = (Get-Date).AddSeconds(15)
            }
        }
        Start-Sleep -Milliseconds 500
    }
    if (!$ready) { throw "服务未能成功就绪: $lastReadinessError`n请查看日志目录: $logDirectory" }

    # 记录状态（包括 AI 实际监听进程）
    $records = @(
        @{ name = 'AI'; id = $ai.Id; started = $ai.StartTime.ToUniversalTime().ToString('o') },
        @{ name = 'Web'; id = $web.Id; started = $web.StartTime.ToUniversalTime().ToString('o') }
    )
    $connAi = Get-NetTCPConnection -LocalPort $aiPort -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($connAi -and $connAi.OwningProcess -and $connAi.OwningProcess -ne $ai.Id) {
        $records += @{ name = 'AI-Worker'; id = $connAi.OwningProcess; started = '' }
    }
    $records | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8

    # Phones on the hotspot must be able to reach port 8000. This requires
    # elevation; when unavailable, print an actionable warning instead of
    # silently leaving the QR code unusable.
    try {
        $ruleName = "Photobooth Web $webPort"
        $existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
        if (!$existing) {
            New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $webPort -Profile Any -ErrorAction Stop | Out-Null
            Write-Host "  已添加 Windows 防火墙入站规则 (TCP $webPort)。" -ForegroundColor Green
        }
    } catch {
        Write-Host "  [提示] 未能自动添加防火墙规则，手机扫码可能需要管理员放行 TCP $webPort。" -ForegroundColor Yellow
    }

    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "Photobooth 本地服务启动成功！" -ForegroundColor Green
    Write-Host "  AI 状态:          $(Get-PhotoboothAiMessage $health)" -ForegroundColor Cyan
    Write-Host "  Photobooth 首页:  http://127.0.0.1:$webPort/" -ForegroundColor Cyan
    Write-Host "  管理后台:         http://127.0.0.1:$webPort/admin/" -ForegroundColor Cyan
    Write-Host "  AI 引擎接口:      http://127.0.0.1:$aiPort/ready" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host "提示: 如需停止服务，请运行 .\stop.ps1" -ForegroundColor Yellow
    Write-Host "      如需重启服务，请运行 .\restart.ps1" -ForegroundColor Yellow
} catch {
    foreach ($process in $startedProcesses) {
        if ($process -and !$process.HasExited) { & taskkill.exe /PID $process.Id /T /F 2>&1 | Out-Null }
    }
    if (Test-Path -LiteralPath $statePath) { Remove-Item -LiteralPath $statePath -Force -ErrorAction SilentlyContinue }
    throw
}
