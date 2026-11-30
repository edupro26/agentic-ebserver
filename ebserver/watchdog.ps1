# Keeps an unattended campaign alive.
#
# Two failures have each cost ~a day: ebserver dies while the Meross plug is cut (it always
# is, mid-measurement), the phone then drains flat, reboots, and loses adb-over-WiFi - which
# needs a USB cable and a person. The crash itself costs minutes; the flat battery costs the
# rest. This runs on a schedule and handles both halves:
#
#   1. no result file for a while  -> turn the plug ON so the phone cannot die
#   2. ebserver not running        -> start it (resume skips whatever is already collected)
#
# Deliberately does NOT try to be clever about why it stopped. Getting power back to the
# device is the thing that matters; a human can diagnose later from the logs.

$ErrorActionPreference = 'SilentlyContinue'

$repo    = Split-Path -Parent $MyInvocation.MyCommand.Path
$srvDir  = Join-Path $repo 'ebserver'
$results = Join-Path (Split-Path -Parent $repo) 'experiment-results'
$logDir  = Join-Path $repo 'report'
$node    = 'C:\Program Files\nodejs\node.exe'
$stallMinutes = 30

# Known devices: ro.product.model -> adb-over-WiFi address.
#
# This repo drives more than one phone, and the restart path has to reconnect adb before a
# relaunched ebserver can see anything. A single hardcoded address makes that path a silent
# no-op on whichever device it is not: the watchdog logs "NO adb device" and gives up, which
# reads exactly like a dead phone. Every address is tried, so the map does not need to know
# which device is currently in use. Add a row when a device joins; update one if DHCP moves it.
$DeviceAddresses = [ordered]@{
    'Pixel-10-Pro' = '192.168.1.199:5555'   # Pixel 10 Pro, Tensor, has ODPM power rails
    '2510DRA23E'   = '192.168.1.85:5555'    # Xiaomi Redmi Note 15 (spinel), MediaTek, no rails
}

# Which of the devices above the campaign should actually drive.
#
# Battery protection and campaign membership are NOT the same list, and treating them as one
# caused a real incident on 2026-11-21: the Pixel was deliberately pulled out of the campaign
# to be charged, but the watchdog still ran `adb connect` on it, so the ebserver it restarted
# found it in getConnectedDevices and resumed measuring it three minutes later. Every device
# above still gets its plug forced ON - that is what keeps a battery from going flat - but
# only the devices named here are reconnected for measurement.
#
# To park a phone: remove it from this list and leave it in $DeviceAddresses.
$CampaignDevices = @('2510DRA23E')

if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$logFile = Join-Path $logDir 'watchdog.log'
function Log($m) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $m" | Add-Content -Path $logFile -Encoding utf8 }

# ---------- is the campaign making progress? ----------
# Measured from ebserver's own log, NOT from result files. Result files stop for ~70 minutes
# during every normal charge pause, so using them flagged a healthy pause as a stall and could
# force the plug on right as the next cell started measuring. The log keeps moving through a
# pause ("Charging... current level" every 60s) and between runs; its longest normal silence is
# a single slow messaging run, a few minutes.
$logPath = Join-Path $srvDir 'ebserver-run.log'
$stalledMin = if (Test-Path $logPath) { [int]((Get-Date) - (Get-Item $logPath).LastWriteTime).TotalMinutes } else { 9999 }

$running = [bool](Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
                  Where-Object { $_.CommandLine -like '*ebserver.js*' })

# ---------- 1. protect the battery ----------
# Only when ebserver is dead, or alive but silent long enough to be hung. A live ebserver owns
# the plug - overriding it mid-measurement is exactly the failure this must never cause.
if ((-not $running) -or ($stalledMin -ge $stallMinutes)) {
    Log "no progress (running=$running, log silent ${stalledMin}m) - forcing Meross plugs ON"
    Push-Location $srvDir
    # Every mapped device, each by its own address. A bare turnPlugOn() used to be enough
    # because the account held one plug; with one plug per phone it now throws rather than
    # guess which to switch - so the watchdog would log an error and protect NO battery,
    # which is the exact failure it exists to prevent. Each address is switched separately
    # and a failure on one must not skip the other, hence the per-device call.
    foreach ($addr in $DeviceAddresses.Values) {
        & $node -e "require('./src/merossCommands').turnPlugOn(process.argv[1]).then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)})" $addr 2>&1 |
            ForEach-Object { Log "  meross ${addr}: $_" }
    }
    Pop-Location
}

# ---------- 2. bring the campaign back ----------
if (-not $running) {
    # Re-establish adb-over-WiFi first; a restarted ebserver with no device just exits.
    # Every known address is tried - connecting to one that is not present costs a few
    # seconds and fails harmlessly, so the watchdog needs no knowledge of which phone is
    # on the bench today.
    $adb = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
    foreach ($name in $CampaignDevices) {
        $addr = $DeviceAddresses[$name]
        if (-not $addr) { Log "  WARNING: '$name' is in \$CampaignDevices but not \$DeviceAddresses - skipped"; continue }
        & $adb connect $addr 2>&1 | ForEach-Object { Log "  adb connect $name ($addr): $_" }
    }
    # Parked devices must not be reconnected, and a stale adb entry from before this run is
    # enough for a restarted ebserver to pick one up again - so drop them explicitly.
    foreach ($name in $DeviceAddresses.Keys) {
        if ($CampaignDevices -contains $name) { continue }
        $addr = $DeviceAddresses[$name]
        & $adb disconnect $addr 2>&1 | ForEach-Object { Log "  adb disconnect (parked) $name ($addr): $_" }
    }

    $devices = & $adb devices 2>&1 | Select-String -Pattern 'device$'
    if (-not $devices) {
        Log "ebserver down but NO adb device - needs manual attention (likely a phone reboot)"
        return
    }

    Log "ebserver not running - starting it"
    $stamp = Get-Date -Format 'MMdd_HHmm'
    foreach ($f in @('ebserver-run.log','ebserver-run.err.log')) {
        $p = Join-Path $srvDir $f
        if (Test-Path $p) { Move-Item $p (Join-Path $srvDir ($f -replace '\.log$', "-$stamp.log")) -Force }
    }
    Start-Process -FilePath $node -ArgumentList 'src/ebserver.js','-ui' `
        -WorkingDirectory $srvDir `
        -RedirectStandardOutput (Join-Path $srvDir 'ebserver-run.log') `
        -RedirectStandardError  (Join-Path $srvDir 'ebserver-run.err.log') `
        -WindowStyle Hidden
    Log "started"
} else {
    if ($stalledMin -lt $stallMinutes) { Log "ok (log active ${stalledMin}m ago)" }
}
