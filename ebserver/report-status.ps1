# Writes a timestamped status snapshot into report/.
# Registered as a scheduled task so it keeps running after the terminal session ends.
# Derives progress from the filesystem rather than a log, so it works no matter how
# ebserver was launched.

$ErrorActionPreference = 'SilentlyContinue'

$repo    = Split-Path -Parent $MyInvocation.MyCommand.Path
$results = Join-Path (Split-Path -Parent $repo) 'experiment-results'
$queue   = Join-Path $repo 'ebserver\experiments_queue.json'
$outDir  = Join-Path $repo 'report'
$adb     = Join-Path $env:LOCALAPPDATA 'Android\Sdk\platform-tools\adb.exe'

if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$now  = Get-Date
$file = Join-Path $outDir ("status-{0}.md" -f $now.ToString('yyyy-MM-dd_HHmm'))
$L    = New-Object System.Collections.Generic.List[string]

function Add($s) { $L.Add($s) }

Add("# Status - $($now.ToString('yyyy-MM-dd HH:mm:ss'))")
Add("")

# ---------- queue ----------
$queued = $null
if (Test-Path $queue) {
    try { $queued = (Get-Content $queue -Raw | ConvertFrom-Json).Count } catch { }
}
Add("## Queue")
if ($null -ne $queued) {
    Add("- experiments in queue: **$queued**")
} else {
    Add("- no experiments_queue.json (queue not generated, or run finished and it was removed)")
}
Add("")

# ---------- results on disk ----------
Add("## Results")
if (Test-Path $results) {
    $runs   = @(Get-ChildItem $results -Recurse -Filter 'batterystats-*.txt')
    $traces = @(Get-ChildItem $results -Recurse -Filter 'perfetto-*.pb')
    $failed = @(Get-ChildItem $results -Recurse -Filter 'FAILED-*.txt')
    $newest = Get-ChildItem $results -Recurse -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1

    Add("- runs collected (batterystats files): **$($runs.Count)**")
    Add("- perfetto traces: **$($traces.Count)**")
    $emptyTraces = @($traces | Where-Object { $_.Length -lt 1024 })
    if ($emptyTraces.Count -gt 0) { Add("- WARNING: $($emptyTraces.Count) trace(s) under 1 KB - tracing may be failing") }

    if ($failed.Count -gt 0) {
        Add("- **INVALID RUNS: $($failed.Count)**")
        foreach ($f in $failed | Select-Object -First 15) {
            Add("    - $($f.FullName.Replace($results,'').TrimStart('\'))")
        }
    } else {
        Add("- invalid runs: none")
    }

    if ($newest) {
        $idle = [int]($now - $newest.LastWriteTime).TotalMinutes
        Add("- last file written: **$idle min ago** ($($newest.Name))")
        if ($idle -gt 30) { Add("- WARNING: nothing written for $idle minutes - the run may have stalled or finished") }
    }
} else {
    Add("- no experiment-results directory yet")
}
Add("")

# ---------- device ----------
Add("## Device")
if (Test-Path $adb) {
    $devs = & $adb devices 2>$null | Select-String "device$"
    if ($devs) {
        Add("- adb reachable: **yes**")
        foreach ($d in $devs) { Add("    - $($d.ToString().Trim())") }
        # Join to a single string and anchor the patterns: an unanchored "level:" also
        # matches "Capacity level:", which returned an array and broke the comparison.
        $batt = (& $adb shell dumpsys battery 2>$null) -join "`n"
        $lvl = if ($batt -match '(?m)^\s*level:\s*(\d+)')        { [int]$Matches[1] } else { $null }
        $ac  = if ($batt -match '(?m)^\s*AC powered:\s*(\w+)')   { $Matches[1] }      else { '?' }
        $st  = if ($batt -match '(?m)^\s*status:\s*(\d+)')       { $Matches[1] }      else { '?' }
        if ($null -ne $lvl) {
            Add("- battery level: **$lvl%**")
            if ($lvl -lt 20) { Add("- WARNING: battery below 20%") }
        } else {
            Add("- battery level: unreadable")
        }
        Add("- AC powered: $ac   (status $st - 2=charging, 3=discharging, 5=full)")
    } else {
        Add("- adb reachable: **NO** - device offline or Wi-Fi adb dropped")
    }
} else {
    Add("- adb not found at $adb")
}
Add("")

# ---------- host ----------
Add("## Host")
$node = Get-Process node -ErrorAction SilentlyContinue
if ($node) { Add("- ebserver (node) running: **yes** ($($node.Count) process, started $($node[0].StartTime.ToString('HH:mm')))") }
else       { Add("- ebserver (node) running: **no**") }
$drive = Get-PSDrive -Name ($repo.Substring(0,1)) -ErrorAction SilentlyContinue
if ($drive) { Add("- free disk: $([math]::Round($drive.Free/1GB,1)) GB") }

$L -join "`r`n" | Out-File -FilePath $file -Encoding utf8
Write-Output "wrote $file"
