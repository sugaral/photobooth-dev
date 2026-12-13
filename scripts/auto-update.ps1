param(
    [string]$Branch = "261214"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root "var\log"
$backupDir = Join-Path $root "var\backups"
$statusPath = Join-Path $root "var\run\update-status.json"
$logPath = Join-Path $logDir "update.log"
New-Item -ItemType Directory -Force -Path $logDir, $backupDir, (Join-Path $root "var\run") | Out-Null
Set-Location $root

function Write-UpdateLog([string]$Message) {
    $line = "[{0}] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
    Add-Content -Path $logPath -Value $line -Encoding UTF8
    Write-Output $line
}

function Save-Status([string]$Status, [string]$Message, [string]$Commit = "") {
    $data = [ordered]@{
        status = $Status
        message = $Message
        branch = $Branch
        commit = $Commit
        updated_at = (Get-Date).ToString("o")
    }
    $data | ConvertTo-Json | Set-Content -Path $statusPath -Encoding UTF8
}

$configPath = Join-Path $root "config\my.config.inc.php"
$configBackup = Join-Path $backupDir ("my.config." + (Get-Date -Format "yyyyMMdd-HHmmss") + ".inc.php")
if (Test-Path $configPath) {
    Copy-Item $configPath $configBackup -Force
}

try {
    if (-not (Test-Path (Join-Path $root ".git"))) {
        throw "当前目录不是 git 仓库，无法自动更新。"
    }

    Write-UpdateLog "开始检查 GitHub 分支 origin/$Branch"
    $fetchOutput = & git fetch origin $Branch --prune 2>&1
    if ($LASTEXITCODE -ne 0) { throw (($fetchOutput | Out-String).Trim()) }

    $remoteCommit = (& git rev-parse "origin/$Branch" 2>$null).Trim()
    $localCommit = (& git rev-parse HEAD 2>$null).Trim()
    if (-not $remoteCommit) { throw "无法读取远端分支 origin/$Branch。" }

    if ($remoteCommit -eq $localCommit) {
        Write-UpdateLog "已经是最新版本：$localCommit"
        Save-Status "latest" "当前已经是最新版本。" $localCommit
        exit 0
    }

    Write-UpdateLog "发现新版本：$localCommit -> $remoteCommit"
    $mergeOutput = & git merge --ff-only "origin/$Branch" 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw ("无法快进更新，请先提交或清理本地修改：`n" + (($mergeOutput | Out-String).Trim()))
    }
    $newCommit = (& git rev-parse HEAD 2>$null).Trim()

    # 依赖安装：有 composer 才执行，不阻断无 Composer 的便携部署。
    $composer = Get-Command composer -ErrorAction SilentlyContinue
    if ($composer) {
        Write-UpdateLog "执行 Composer 依赖更新"
        $composerOutput = & $composer.Source install --no-dev --no-interaction --prefer-dist 2>&1
        if ($LASTEXITCODE -ne 0) { throw (($composerOutput | Out-String).Trim()) }
    } else {
        Write-UpdateLog "未发现 Composer，跳过 PHP 依赖安装"
    }

    if (-not (Test-Path $configPath) -and (Test-Path $configBackup)) {
        Copy-Item $configBackup $configPath -Force
        Write-UpdateLog "已恢复本地配置"
    }

    Write-UpdateLog "更新完成：$newCommit"
    Save-Status "success" "更新成功。" $newCommit
    exit 0
}
catch {
    if (-not (Test-Path $configPath) -and (Test-Path $configBackup)) {
        Copy-Item $configBackup $configPath -Force
    }
    $message = $_.Exception.Message
    Write-UpdateLog "更新失败：$message"
    Save-Status "error" $message
    Write-Error $message
    exit 1
}
