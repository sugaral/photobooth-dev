param(
    [string]$Branch = "261221"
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

function Invoke-NativeCapture([string]$FilePath, [string[]]$Arguments) {
    $previous = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    try {
        $output = & $FilePath @Arguments 2>&1
        $code = $LASTEXITCODE
    } finally {
        $ErrorActionPreference = $previous
    }
    return [pscustomobject]@{ ExitCode = $code; Output = ($output | Out-String).Trim() }
}

function Save-Status([string]$Status, [string]$Message, [string]$Commit = "") {
    $data = [ordered]@{
        status = $Status
        message = $Message
        branch = $Branch
        commit = $Commit
        updated_at = (Get-Date).ToString("o")
    }
    $json = $data | ConvertTo-Json
    [System.IO.File]::WriteAllText($statusPath, $json, (New-Object System.Text.UTF8Encoding($false)))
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
    $fetch = Invoke-NativeCapture "git" @("-c", "http.version=HTTP/1.1", "fetch", "origin", $Branch, "--prune")
    if ($fetch.ExitCode -ne 0) { throw $fetch.Output }

    $remoteCommit = (& git rev-parse FETCH_HEAD 2>$null).Trim()
    $localCommit = (& git rev-parse HEAD 2>$null).Trim()
    if (-not $remoteCommit) { throw "无法读取远端分支 origin/$Branch。" }

    if ($remoteCommit -eq $localCommit) {
        Write-UpdateLog "已经是最新版本：$localCommit"
        Save-Status "latest" "当前已经是最新版本。" $localCommit
        exit 0
    }

    Write-UpdateLog "发现新版本：$localCommit -> $remoteCommit"
    $merge = Invoke-NativeCapture "git" @("merge", "--ff-only", "FETCH_HEAD")
    if ($merge.ExitCode -ne 0) {
        throw ("无法快进更新，请先提交或清理本地修改：`n" + $merge.Output)
    }
    $newCommit = (& git rev-parse HEAD 2>$null).Trim()

    # 依赖安装：有 composer 才执行，不阻断无 Composer 的便携部署。
    $composer = Get-Command composer -ErrorAction SilentlyContinue
    if ($composer) {
        Write-UpdateLog "执行 Composer 依赖更新"
        $composerResult = Invoke-NativeCapture $composer.Source @("install", "--no-dev", "--no-interaction", "--prefer-dist", "--no-scripts")
        if ($composerResult.ExitCode -ne 0) { throw $composerResult.Output }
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
