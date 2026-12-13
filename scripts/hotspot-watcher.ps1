# Runs in the interactive desktop session. PHP writes a small request file;
# this watcher invokes the WinRT hotspot helper with the current SSID/password.
$root = Split-Path -Parent $PSScriptRoot
$request = Join-Path $root 'var/run/hotspot-request.json'
$log = Join-Path $root 'var/log/hotspot.log'
$configFile = Join-Path $root 'var/run/hotspot-config.json'
$startupSsid = 'photobooth'
$startupPass = 'Photobooth@2026'
try {
    if (Test-Path -LiteralPath $configFile) {
        $cfg = Get-Content -LiteralPath $configFile -Raw | ConvertFrom-Json
        if ([string]$cfg.ssid -ne '') { $startupSsid = [string]$cfg.ssid }
        if ([string]$cfg.pass -ne '') { $startupPass = [string]$cfg.pass }
    }
} catch {}
try {
    & (Join-Path $PSScriptRoot 'enable-hotspot.ps1') -Ssid $startupSsid -Passphrase $startupPass
    "$(Get-Date -Format o) WATCHER startup hotspot ready" | Add-Content -LiteralPath $log
} catch {
    "$(Get-Date -Format o) WATCHER startup error $($_.Exception.Message)" | Add-Content -LiteralPath $log
}
$last = ''
while ($true) {
    try {
        if (Test-Path -LiteralPath $request) {
            $raw = Get-Content -LiteralPath $request -Raw -ErrorAction Stop
            $data = $raw | ConvertFrom-Json
            $ssid = [string]$data.ssid
            $pass = [string]$data.pass
            $at = [string]$data.at
            $stamp = "$at|$ssid|$pass"
            if ($ssid -ne '' -and $pass -ne '' -and $stamp -ne $last) {
                $last = $stamp
                & (Join-Path $PSScriptRoot 'enable-hotspot.ps1') -Ssid $ssid -Passphrase $pass
                "$(Get-Date -Format o) WATCHER handled $ssid" | Add-Content -LiteralPath $log
            }
        }
    } catch {
        "$(Get-Date -Format o) WATCHER error $($_.Exception.Message)" | Add-Content -LiteralPath $log
    }
    Start-Sleep -Milliseconds 700
}
