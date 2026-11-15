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
    Log "no progress (running=$running, log silent ${stalledMin}m) - forcing Meross plug ON"
    Push-Location $srvDir
    & $node -e "require('./src/merossCommands').turnPlugOn().then(()=>process.exit(0)).catch(e=>{console.error(e.message);process.exit(1)})" 2>&1 |
        ForEach-Object { Log "  meross: $_" }
    Pop-Location
}

# ---------- 2. bring the campaign back ----------
if (-not $running) {
    # Re-establish adb-over-WiFi first; a restarted ebserver with no device just exits.
    $adb = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'
    & $adb connect 192.168.1.199:5555 2>&1 | ForEach-Object { Log "  adb: $_" }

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
