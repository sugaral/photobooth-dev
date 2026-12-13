# Ensures the Windows mobile hotspot is on with the kiosk SSID/password.
# Called by local-services.ps1 on start; safe to run repeatedly.
# NOTE: must run under Windows PowerShell 5.1 (WinRT types resolve there).
param(
    [string]$Ssid = 'photobooth',
    [string]$Passphrase = '88888888'
)
$logDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'var/log'
New-Item -ItemType Directory -Path $logDir -Force | Out-Null
$out = Join-Path $logDir 'hotspot.log'
try {
    [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager,Windows.Networking.NetworkOperators,ContentType=WindowsRuntime] | Out-Null
    [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime] | Out-Null
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $methods = [System.WindowsRuntimeSystemExtensions].GetMethods()
    $asTaskAction = $methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType -eq [Windows.Foundation.IAsyncAction] } | Select-Object -First 1
    $asTaskGeneric = $methods | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.IsGenericMethod } | Select-Object -First 1
    $profile = [Windows.Networking.Connectivity.NetworkInformation]::GetInternetConnectionProfile()
    if ($null -eq $profile) {
        # Offline events are normal for a kiosk. Reuse any connected profile
        # (Ethernet/Wi-Fi without uplink) instead of silently refusing to
        # start the local hotspot.
        try {
            $profiles = [Windows.Networking.Connectivity.NetworkInformation]::GetConnectionProfiles()
            foreach ($p in $profiles) {
                if ($null -ne $p -and $null -ne $p.NetworkAdapter) {
                    $profile = $p
                    break
                }
            }
        } catch {}
    }
    if ($null -eq $profile) {
        "$(Get-Date -Format o) SKIP no connection profile available" | Add-Content $out
        try {
            $statusPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'var/run/hotspot-status.json'
            @{ state = 'no_profile'; at = (Get-Date -Format o) } | ConvertTo-Json | Set-Content -LiteralPath $statusPath -Encoding UTF8
        } catch {}
        exit 0
    }
    $mgr = [Windows.Networking.NetworkOperators.NetworkOperatorTetheringManager]::CreateFromConnectionProfile($profile)
    $needConfig = $true
    try {
        $current = $mgr.GetCurrentAccessPointConfiguration()
        $needConfig = ($current.Ssid -ne $Ssid -or $current.Passphrase -ne $Passphrase)
    } catch {
        "$(Get-Date -Format o) WARN cannot read AP config: $($_.Exception.Message)" | Add-Content $out
    }
    if ($needConfig) {
        try {
            # Windows may refuse to change the passphrase while the AP is on.
            if ($mgr.TetheringOperationalState -eq 'On') {
                $stop = $mgr.StopTetheringAsync()
                $stopTask = $asTaskGeneric.MakeGenericMethod([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]).Invoke($null, @($stop))
                $stopTask.Wait()
                Start-Sleep -Seconds 2
            }
            $cfg = New-Object Windows.Networking.NetworkOperators.NetworkOperatorTetheringAccessPointConfiguration
            $cfg.Ssid = $Ssid
            $cfg.Passphrase = $Passphrase
            $task = $asTaskAction.Invoke($null, @($mgr.ConfigureAccessPointAsync($cfg)))
            $task.Wait()
        } catch {
            "$(Get-Date -Format o) WARN configure failed: $($_.Exception.Message)" | Add-Content $out
        }
    }
    if ($mgr.TetheringOperationalState -ne 'On') {
        $op = $mgr.StartTetheringAsync()
        $task = $asTaskGeneric.MakeGenericMethod([Windows.Networking.NetworkOperators.NetworkOperatorTetheringOperationResult]).Invoke($null, @($op))
        $task.Wait()
        "$(Get-Date -Format o) START $($task.Result.Status) $($task.Result.AdditionalErrorMessage)" | Add-Content $out
        Start-Sleep -Seconds 6
        "$(Get-Date -Format o) STATE $($mgr.TetheringOperationalState)" | Add-Content $out
    } else {
        "$(Get-Date -Format o) OK already on" | Add-Content $out
    }

    # Publish the ICS gateway address for QR generation. Avoid hard-coding
    # 192.168.137.1 in the web layer.
    try {
        # Prefer the actual Wi-Fi Direct / mobile-hotspot adapter. 192.168.137.1
        # may belong to a VMware/Hyper-V adapter and is not reachable by phones.
        $hotspotIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
            Where-Object { $_.InterfaceAlias -match '本地连接|Local Area Connection|Wi-Fi Direct|无线|热点' -and $_.IPAddress -like '192.168.137.*' } |
            Select-Object -First 1 -ExpandProperty IPAddress)
        if (!$hotspotIp) {
            $hotspotIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.InterfaceAlias -match '本地连接|Local Area Connection|Wi-Fi Direct|无线|热点' -and $_.IPAddress -notlike '169.254.*' } |
                Select-Object -First 1 -ExpandProperty IPAddress)
        }
        if (!$hotspotIp) {
            $hotspotIp = (Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
                Where-Object { $_.IPAddress -like '192.168.137.*' -and $_.InterfaceAlias -notmatch 'VMware|VirtualBox|Hyper-V' } |
                Select-Object -First 1 -ExpandProperty IPAddress)
        }
        if ($hotspotIp) {
            $ipPath = Join-Path (Split-Path -Parent $PSScriptRoot) 'var/run/hotspot-ip.txt'
            [System.IO.File]::WriteAllText($ipPath, $hotspotIp, (New-Object System.Text.UTF8Encoding($false)))
        }
    } catch {}
} catch {
    "$(Get-Date -Format o) FAIL $($_.Exception.Message)" | Add-Content $out
}
