const fs = require("fs");
const os = require("os");
const util = require("util");
const exec = util.promisify(require("child_process").exec);
const { spawn } = require("child_process");
const path = require("path");

// `xcode-select` on this machine may point at the bare Command Line Tools, which lack
// devicectl/xctrace/real-device building. Point child processes at full Xcode.app instead
// of requiring every user to `export DEVELOPER_DIR` (or `sudo xcode-select -s`) by hand.
if (!process.env.DEVELOPER_DIR) {
  const XCODE_DEVELOPER_DIR = "/Applications/Xcode.app/Contents/Developer";
  if (fs.existsSync(XCODE_DEVELOPER_DIR)) {
    process.env.DEVELOPER_DIR = XCODE_DEVELOPER_DIR;
  }
}

function createDirIfNotExists(fs, dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, {recursive: true});
  }
}

async function getConnectedDevices() {
  // `--device <UDID>` still overrides this, but if it's omitted we auto-detect any
  // paired, currently-connected physical iOS device via devicectl (the same identifier
  // format accepted by `-destination id=...`).
  const tmpJsonPath = path.join(os.tmpdir(), `devicectl-list-${Date.now()}.json`);
  try {
    await exec(`xcrun devicectl list devices --json-output "${tmpJsonPath}"`);
    const data = JSON.parse(fs.readFileSync(tmpJsonPath, "utf8"));
    const devices = (data.result && data.result.devices) || [];
    return devices
      .filter((d) =>
        d.hardwareProperties?.platform === "iOS" &&
        d.hardwareProperties?.reality === "physical" &&
        d.connectionProperties?.pairingState === "paired" &&
        !!d.connectionProperties?.transportType // present only when actually connected right now
      )
      .map((d) => d.identifier);
  } catch (error) {
    console.error("Error listing iOS devices via devicectl:", error.message);
    return [];
  } finally {
    fs.unlink(tmpJsonPath, () => {});
  }
}

// No iPad model has ever shipped with a rear camera flash unit, so FlashlightTest can
// never produce meaningful data there (confirmed live: tapping the torch button on an
// iPad does nothing - there's no hardware for it to control). Used by UIModule.js to
// automatically drop FlashlightTest from the per-device queue on an iPad instead of
// requiring a hand-maintained per-device config.json.
async function isIPad(targetDevice) {
  const tmpJsonPath = path.join(os.tmpdir(), `devicectl-model-${Date.now()}.json`);
  try {
    await exec(`xcrun devicectl list devices --json-output "${tmpJsonPath}"`);
    const data = JSON.parse(fs.readFileSync(tmpJsonPath, "utf8"));
    const devices = (data.result && data.result.devices) || [];
    const match = devices.find((d) => d.identifier === targetDevice);
    return match?.hardwareProperties?.deviceType === "iPad";
  } catch (error) {
    console.error("Error checking device model via devicectl:", error.message);
    return false;
  } finally {
    fs.unlink(tmpJsonPath, () => {});
  }
}

async function connectWifi() { return "127.0.0.1"; }
async function bootstrapWifiConnections() { return; }

async function cleanBatteryStatus(targetDevice = "") { return; }

// There's no host-side way to query iOS battery level without Instruments/lockdown
// pairing, so we fall back to the last percentage observed in the on-device samples
// captured by the previous run (see startUITest). Good enough for the charge-safety
// check in UIModule.js; unknown until the first run completes.
let lastKnownBatteryPercent = null;
async function getBatteryLevel(targetDevice = "") {
  return lastKnownBatteryPercent !== null ? lastKnownBatteryPercent : 100;
}

async function disableCharging(targetDevice = "") { return; }
// iOS charging is not controllable from here, so there is nothing to wait for.
async function isCharging(targetDevice = "") { return false; }
async function waitUntilDischarging(targetDevice = "", timeoutMs = 0) { return true; }
async function enableCharging(targetDevice = "") { return; }

async function buildOutputDir(targetDevice = "", framework, currentTest) {
  const deviceName = targetDevice.replace(/ /g, "-") || "iOS-Device";
  const baseDir = "../../experiment-results";

  const parameterFolders = currentTest.split("_").map((segment) => {
    const [key, value] = segment.split("-");
    return key && value ? `${key}-${value}` : segment;
  });

  let currentPath = `${baseDir}/${framework}/${deviceName}`;
  for (const folder of parameterFolders) {
    currentPath = `${currentPath}/${folder}`;
    createDirIfNotExists(fs, currentPath);
  }

  return currentPath;
}

async function outputBatteryStatsTo(targetDevice, framework, currentTest, counter, packageName) {
  // iOS has no dumpsys equivalent without Instruments/lockdown pairing, so the summary
  // is derived from the on-device battery samples captured during the test (see startUITest).
  const dir = await buildOutputDir(targetDevice, framework, currentTest);
  const csvPath = `${dir}/batterymanager-${counter}.csv`;

  let summary = "No battery samples were captured for this run.\n";
  if (fs.existsSync(csvPath)) {
    const rows = fs
      .readFileSync(csvPath, "utf8")
      .trim()
      .split("\n")
      .slice(1)
      .filter(Boolean)
      .map((line) => line.split(","));

    if (rows.length > 0) {
      const [firstTs, firstLevel, firstState] = rows[0];
      const [lastTs, lastLevel, lastState] = rows[rows.length - 1];
      const durationSeconds = ((Number(lastTs) - Number(firstTs)) / 1000).toFixed(1);
      summary =
        [
          `Battery level start: ${firstLevel}% (${firstState})`,
          `Battery level end:   ${lastLevel}% (${lastState})`,
          `Delta:               ${Number(lastLevel) - Number(firstLevel)}%`,
          `Duration:            ${durationSeconds}s`,
          `Samples:             ${rows.length}`,
        ].join("\n") + "\n";
    }
  }

  fs.writeFileSync(`${dir}/batterystats-${counter}.txt`, summary);
}

async function outputBatteryStatsTest(framework, currentTest, counter, packageName) {
  await outputBatteryStatsTo("", framework, currentTest, counter, packageName);
}

// Android-only: BaseWriteTest.java's second BatteryManager-based reading has no iOS
// equivalent yet, so this is a no-op to keep UIModule.js's shared flow working.
async function pullBatteryManagerApiReadings(targetDevice, framework, currentTest, counter, packageName) {
  return;
}

// Set by startUITest whenever it parses a USERENERGY_BATTERY_CSV block out of the
// on-device test's stdout. Consumed by the poller's stop() once the run finishes.
let lastBatteryCsv = null;

async function startBatteryPolling(targetDevice = "") {
  lastBatteryCsv = null;
  return {
    stop: async (dir, counter) => {
      if (lastBatteryCsv) {
        fs.writeFileSync(`${dir}/batterymanager-${counter}.csv`, lastBatteryCsv);
        lastBatteryCsv = null;
      }
    },
  };
}

// --- Power tracing (xctrace / Instruments "Power Profiler") ---
//
// The public battery-level API (see outputBatteryStatsTo above) only reports in 5%
// steps on this hardware, which is too coarse to compare energy use between test
// conditions over a 15-140s run - most runs show a flat 0% delta regardless of what
// the app was actually doing. `xctrace record --template "Power Profiler"` reads the
// device's real power-management telemetry instead (not the sandboxed battery API),
// giving a `SystemPowerLevel.power-usage` reading in %/hour at ~1Hz with full
// floating-point precision - confirmed live: real, varying, non-quantized values
// during actual video playback and feed-scrolling, vs. a flat 0.0%/hr baseline.
//
// Two things this depends on, both confirmed live rather than assumed:
// - The device must be genuinely unplugged. `battery_state: full`/`charging` masks
//   the signal entirely (external power reads as ~0%/hr net drain); `unplugged`
//   shows the real rate.
// - xctrace and XCUITest's automation session cannot both be *established* at the
//   same time (attaching an xctrace recording first makes a subsequent XCUITest
//   launch fail with "Timed out while enabling automation mode"). But once an
//   XCUITest run is already in progress, attaching a recording to its target app
//   alongside it works fine - confirmed by running a full Instagram scroll/like test
//   to completion with a concurrent recording attached throughout. So the recording
//   is started (with its own internal retry, since the target app doesn't exist yet
//   the instant the test kicks off) right after `startUITest`'s process launches,
//   not before it, unlike Android's Perfetto trace which starts before the app.

// xctrace identifies devices by the older Instruments-style UDID, which is a
// different string than the identifier devicectl/`-destination id=...` uses for the
// same physical device. Bridged via the human-readable device name, which matches in
// both tools.
// The devicectl-id -> device-name mapping is safe to cache (stable for the life of a
// process), but whether that name currently appears in xctrace's *online* device list
// is deliberately re-checked fresh on every call, not cached. Confirmed this matters
// live: the Wi-Fi debug tunnel dropped mid-campaign earlier in this project's use, and
// a cached "reachable" answer would have kept every subsequent startPowerTrace call
// silently burning its full retry budget against an unreachable device for the rest of
// the run, with nothing surfaced beyond "no power trace captured" each time.
let deviceNameCache = {};

async function resolveXctraceDeviceId(targetDevice) {
  try {
    let deviceName = deviceNameCache[targetDevice];
    if (deviceName === undefined) {
      const tmpJsonPath = path.join(os.tmpdir(), `devicectl-name-${Date.now()}.json`);
      await exec(`xcrun devicectl list devices --json-output "${tmpJsonPath}"`);
      const data = JSON.parse(fs.readFileSync(tmpJsonPath, "utf8"));
      fs.unlink(tmpJsonPath, () => {});
      const devices = (data.result && data.result.devices) || [];
      const match = devices.find((d) => d.identifier === targetDevice);
      deviceName = match?.deviceProperties?.name || null;
      deviceNameCache[targetDevice] = deviceName;
    }
    if (!deviceName) return null;

    const { stdout } = await exec(`xcrun xctrace list devices`);
    // Only the "== Devices ==" section (before "Devices Offline"/"Simulators") is
    // actually reachable for recording - re-derived fresh every call (see above).
    const onlineSection = stdout.split(/==\s*Devices Offline\s*==/)[0];
    const escaped = deviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Format is "Name (osVersion) (UDID)" - two parenthetical groups, not one.
    const re = new RegExp(`${escaped}\\s*\\([^)]*\\)\\s*\\(([0-9A-Fa-f-]+)\\)`, "m");
    const m = onlineSection.match(re);
    return m ? m[1] : null;
  } catch (_) {
    return null;
  }
}

// Not derivable from config.json (which only knows our own test-runner's bundle id,
// not the third-party app each Swift file happens to target) - verified empirically
// against each app's actual running process name on-device. GoogleKeepTest's real
// process ("MobileNotes", confirmed via `devicectl device info processes` - its
// executable name differs from both its bundle id and its "Notes" display name) is
// intermittently unreachable by xctrace even when devicectl shows it running; left
// mapped rather than omitted since it works most of the time, and startPowerTrace's
// retry loop degrades to "no trace captured" gracefully rather than failing the test.
const IOS_POWER_TRACE_PROCESS_NAME = {
  YouTubeTest: "YouTube",
  InstagramTest: "Instagram",
  TikTokTest: "TikTok",
  WhatsAppTest: "WhatsApp",
  SignalTest: "Signal",
  TelegramTest: "Telegram",
  GoogleKeepTest: "MobileNotes",
};

// Apple's published spec for this exact device (iPad Air 11-inch, M4): "Built-in
// 28.93-watt-hour rechargeable lithium-polymer battery" (apple.com/ipad-air/specs).
// `power-usage` is a %-of-capacity drain *rate*, not a direct current/voltage reading
// like Android's BatteryManager-based power_mw - this is what undoes that
// normalization back into a real, comparable energy unit. Re-verify this constant if
// the suite ever runs against a different iPad/iPhone model.
const IOS_BATTERY_CAPACITY_WH = 28.93;

async function checkPowerTraceSupport(targetDevice = "") {
  const xctraceId = await resolveXctraceDeviceId(targetDevice);
  return !!xctraceId;
}

// `power-usage` is a device-wide reading (SystemPowerLevel's own columns -
// display-power, display-apl, display-brightness - are inherently system-wide, not
// per-app; confirmed live that xctrace can only ever attach to the one process XCUITest
// is actively driving anyway, so there was no way to test this by attaching elsewhere
// mid-test). A raw total therefore mixes in whatever the OS/display cost while the app
// happened to be in the foreground, which for a screen-on idle device turns out to be
// most of it - confirmed live: idle (home screen, 100% brightness, nothing running)
// measured ~20.6%/hr, vs. ~23.6%/hr for steady-state YouTube playback at the same
// brightness - i.e. ~87% of the "video playback" reading is just screen-on baseline,
// not video-specific. Measuring this once per process lifetime and reporting both the
// raw and baseline-subtracted ("marginal") figures in every summary makes that visible
// instead of silently folding it into every app's number.
// `undefined` = not yet attempted; `null` = attempted once and failed (stays null,
// deliberately not retried - see startPowerTrace); a number = the measured value.
let cachedIdleBaselineWatts = undefined;

async function measureIdleBaseline(targetDevice, durationSeconds = 30) {
  const xctraceId = await resolveXctraceDeviceId(targetDevice);
  if (!xctraceId) return null;

  // Confirmed live: attaching to SpringBoard by its just-looked-up pid can still fail
  // with "Cannot find process for provided pid" - a transient race, not a permanent
  // condition (a fixed pid for a long-lived system process isn't "wrong" a moment
  // later). This is a one-time, non-blocking measurement, so a few retries cost a
  // negligible amount of extra time against the ~30s already budgeted for it.
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const tracePath = path.join(os.tmpdir(), `userenergy_baseline_${Date.now()}.trace`);
    try {
      const { stdout: processesOut } = await exec(`xcrun devicectl device info processes --device "${targetDevice}"`);
      // SpringBoard's pid, not its name - confirmed live that xctrace can fail to
      // resolve "SpringBoard" by name (works fine by pid) depending on session state.
      const match = processesOut.match(/^\s*(\d+)\s+\/System\/Library\/CoreServices\/SpringBoard\.app\/SpringBoard\s*$/m);
      if (!match) continue;
      const springboardPid = match[1];

      await exec(
        `xcrun xctrace record --template "Power Profiler" --device "${xctraceId}" --attach ${springboardPid} --output "${tracePath}" --time-limit ${durationSeconds}s`,
        { maxBuffer: 1024 * 1024 * 50 }
      );
      const { stdout } = await exec(
        `xcrun xctrace export --input "${tracePath}" --xpath '/trace-toc/run[@number="1"]/data/table[@schema="SystemPowerLevel"]'`,
        { maxBuffer: 1024 * 1024 * 50 }
      );
      const rows = parseSystemPowerLevelXml(stdout);
      if (rows.length < 2) continue;
      return integratePowerTrace(rows, IOS_BATTERY_CAPACITY_WH).avgWatts;
    } catch (error) {
      console.log(`[iOS] Idle baseline attempt ${attempt}/${MAX_ATTEMPTS} failed: ${error.message}`);
    } finally {
      fs.rm(tracePath, { recursive: true, force: true }, () => {});
    }
  }
  return null;
}

async function startPowerTrace(targetDevice = "", className = "") {
  const processName = IOS_POWER_TRACE_PROCESS_NAME[className];
  if (!processName) return null;

  const xctraceId = await resolveXctraceDeviceId(targetDevice);
  if (!xctraceId) return null;

  // One-time per process lifetime (not per-run) - the device must be genuinely
  // unplugged and otherwise idle for this to mean anything. Confirmed live this is a
  // real failure mode, not theoretical: the established workflow is "start the CLI over
  // USB to confirm the tunnel/build work, then unplug" - meaning the very first call
  // here, exactly when this fires, usually happens while still on external power, which
  // reads as ~0 W (no net drain) - see the "must be genuinely unplugged" note on
  // IOS_BATTERY_CAPACITY_WH above. A real idle-but-unplugged iPad with the screen on
  // measured ~5.9-6.0 W in every actual test tonight, so anything implausibly low is
  // almost certainly "still plugged in," not a real reading - reject and retry on a
  // later call instead of permanently caching a useless baseline for the whole campaign.
  const MIN_PLAUSIBLE_IDLE_WATTS = 1.0;
  if (cachedIdleBaselineWatts === undefined || (typeof cachedIdleBaselineWatts === "number" && cachedIdleBaselineWatts < MIN_PLAUSIBLE_IDLE_WATTS)) {
    console.log(`[iOS] Measuring idle baseline power (~30s)...`);
    const measured = await measureIdleBaseline(targetDevice);
    if (measured !== null && measured < MIN_PLAUSIBLE_IDLE_WATTS) {
      console.log(`[iOS] Idle baseline measured ${measured.toFixed(3)} W - implausibly low, device is likely still on external power. Not caching; will retry on a later run.`);
    } else {
      cachedIdleBaselineWatts = measured;
      console.log(
        cachedIdleBaselineWatts !== null
          ? `[iOS] Idle baseline: ${cachedIdleBaselineWatts.toFixed(3)} W`
          : `[iOS] Idle baseline measurement failed - power trace summaries will report raw totals only.`
      );
    }
  }

  const stamp = Date.now();
  const tracePath = path.join(os.tmpdir(), `userenergy_powertrace_${stamp}.trace`);
  const logPath = path.join(os.tmpdir(), `userenergy_powertrace_${stamp}.log`);
  const sentinelPath = path.join(os.tmpdir(), `userenergy_powertrace_${stamp}.done`);

  // The target app doesn't exist yet the instant this is called (startUITest, which
  // actually launches it, is kicked off around the same time) - retry the attach
  // every second until it succeeds or stopAndPullPowerTrace below signals we're done
  // waiting (touches $SENTINEL), whichever comes first. `rm -rf` before each attempt
  // since a failed attach can leave a zero-byte/partial .trace behind that would
  // otherwise make the next attempt fail with "file already exists".
  const pidPath = path.join(os.tmpdir(), `userenergy_powertrace_${stamp}.pid`);
  // Records xcrun's own pid (not the bash wrapper's) so stopAndPullPowerTrace can send
  // SIGINT precisely to it - xctrace treats SIGINT as "stop and finalize the recording"
  // (same as pressing Ctrl-C interactively), not a hard kill, so this is required for
  // the resulting .trace to actually be readable afterward.
  // Confirmed live, a real race: when the target app quits on its own (its own
  // XCUITest's cleanup step), xctrace notices ("Target app exited, ending recording")
  // and saves the trace and exits *before* stopAndPullPowerTrace below ever runs (it
  // only runs once startUITest's whole xcodebuild invocation returns, which is later).
  // A naive retry loop cycles back around in that gap, and its next "rm -rf" deletes
  // the trace that was just successfully saved, before Node ever reads it. So this
  // breaks out the instant a trace directory actually exists on disk - proof a
  // recording genuinely completed, for any reason (app exit, our SIGINT, hitting a
  // time limit) - rather than waiting on the sentinel file for that case; the sentinel
  // is only needed to stop *further attach retries* when nothing has been captured yet.
  // Confirmed live: if the calling Node process ever exits abnormally before reaching
  // stopAndPullPowerTrace (crash, an aborted debug run, etc.), this detached background
  // loop has nothing left to signal it and retries forever - and while doing so it
  // holds the system's single kernel-profiling (kperf) lock, silently blocking every
  // future recording attempt until manually killed. A hard attempt cap is a safety net
  // against that, independent of the sentinel-file handshake used for normal shutdown.
  const MAX_ATTACH_ATTEMPTS = 180; // ~3 minutes at 1/sec
  const script = `
    attempts=0
    while [ ! -f "${sentinelPath}" ] && [ "$attempts" -lt ${MAX_ATTACH_ATTEMPTS} ]; do
      attempts=$((attempts + 1))
      rm -rf "${tracePath}"
      xcrun xctrace record --template "Power Profiler" --device "${xctraceId}" --attach "${processName}" --output "${tracePath}" >> "${logPath}" 2>&1 &
      XCTRACE_PID=$!
      echo $XCTRACE_PID > "${pidPath}"
      wait $XCTRACE_PID
      [ -d "${tracePath}" ] && break
      sleep 1
    done
  `;

  const child = spawn("bash", ["-c", script], { detached: true, stdio: "ignore" });
  return { child, tracePath, logPath, sentinelPath, pidPath, className };
}

async function stopAndPullPowerTrace(targetDevice = "", handle, dir, counter) {
  if (!handle) return;
  try {
    // Signal the retry loop to stop retrying, then Ctrl-C-equivalent the actual
    // xctrace process directly by its own pid (SIGINT is how xctrace itself gracefully
    // stops and finalizes a recording - confirmed live that a bare/late-read pid or an
    // insufficient wait after signaling leaves a .trace that `xctrace export` rejects
    // with "Document Missing Template Error").
    fs.writeFileSync(handle.sentinelPath, "");
    let xctracePid = fs.existsSync(handle.pidPath) ? parseInt(fs.readFileSync(handle.pidPath, "utf8").trim(), 10) : null;
    // Defensive check against the (low-probability, but real) window where the pidfile
    // holds a pid from an attempt that has already exited and been reaped, and the OS
    // has since reused that same pid for an unrelated process - confirm it's still
    // actually an xctrace/xcrun process before signaling it.
    if (xctracePid) {
      try {
        const { stdout: comm } = await exec(`ps -p ${xctracePid} -o comm=`);
        if (!/xctrace|xcrun/.test(comm)) xctracePid = null;
      } catch (_) {
        xctracePid = null; // ps failing means the pid no longer exists.
      }
    }
    if (xctracePid) {
      try { process.kill(xctracePid, "SIGINT"); } catch (_) {}
    } else {
      // Attach never succeeded (no recording ever actually started) - just stop the
      // retry-loop wrapper itself.
      try { process.kill(-handle.child.pid, "SIGINT"); } catch (_) {}
    }

    // Give xctrace time to finalize the trace package after SIGINT.
    await new Promise((r) => setTimeout(r, 6000));

    if (!fs.existsSync(handle.tracePath)) {
      console.log(`[iOS] No power trace captured for ${handle.className} (attach likely never succeeded - see ${handle.logPath})`);
      return;
    }

    const { stdout } = await exec(
      `xcrun xctrace export --input "${handle.tracePath}" --xpath '/trace-toc/run[@number="1"]/data/table[@schema="SystemPowerLevel"]'`,
      { maxBuffer: 1024 * 1024 * 50 }
    );

    const rows = parseSystemPowerLevelXml(stdout);
    if (rows.length === 0) {
      // Distinct from the "attach never succeeded" case above: a trace file *was*
      // produced, but parsing it found no usable rows - most likely xctrace's internal
      // export schema having changed under a future Xcode update (this parsing is
      // regex-based against an undocumented, unversioned internal format). Surfaced
      // loudly rather than silently writing a header-only CSV, since that failure mode
      // would otherwise look identical to "ran fine, nothing to report."
      console.log(`[iOS] WARNING: power trace for ${handle.className} produced a trace file but zero parseable rows - xctrace's export format may have changed. Trace kept at ${handle.tracePath} for inspection.`);
      return;
    }

    const csvLines = ["elapsed_seconds,power_usage_percent_per_hour"];
    for (const row of rows) {
      csvLines.push(`${row.elapsedSeconds.toFixed(3)},${row.powerUsage.toFixed(6)}`);
    }
    fs.writeFileSync(`${dir}/powertrace-${counter}.csv`, csvLines.join("\n") + "\n");

    if (rows.length >= 2) {
      const { totalJoules, avgWatts, durationSeconds, measuredCoveragePct } = integratePowerTrace(rows, IOS_BATTERY_CAPACITY_WH);
      const summaryLines = [
        `Duration:            ${durationSeconds.toFixed(1)}s`,
        `Samples:             ${rows.length}`,
        `Directly measured:   ${measuredCoveragePct.toFixed(1)}% of duration (rest linearly interpolated across sampling gaps >${GAP_THRESHOLD_SECONDS}s - these occur while XCUITest is actively driving the screen, e.g. during setup)`,
        `Average power:       ${avgWatts.toFixed(3)} W`,
        `Total energy:        ${totalJoules.toFixed(2)} J`,
      ];
      if (typeof cachedIdleBaselineWatts === "number") {
        const marginalWatts = avgWatts - cachedIdleBaselineWatts;
        summaryLines.push(
          ``,
          `Idle baseline:       ${cachedIdleBaselineWatts.toFixed(3)} W (device idle, screen on, measured once at campaign start)`,
          `Marginal power:      ${marginalWatts.toFixed(3)} W (average minus idle baseline - NOTE: this is still device-wide, not attributed to this app specifically; see IOS_POWER_TRACE_PROCESS_NAME's comment)`,
          `Marginal energy:     ${(marginalWatts * durationSeconds).toFixed(2)} J`
        );
      } else {
        summaryLines.push(``, `(no idle baseline available for this run - raw totals only)`);
      }
      summaryLines.push(``, `(derived from the %/hour drain rate x ${IOS_BATTERY_CAPACITY_WH} Wh rated capacity - see IOS_BATTERY_CAPACITY_WH in iosCommands.js)`);
      fs.writeFileSync(`${dir}/powertrace-summary-${counter}.txt`, summaryLines.join("\n") + "\n");
    }
  } catch (error) {
    console.log(`[iOS] Error pulling power trace for ${handle.className}: ${error.message}`);
  } finally {
    // .trace output is a directory bundle, not a single file - fs.unlink can't remove it.
    fs.rm(handle.tracePath, { recursive: true, force: true }, () => {});
    fs.unlink(handle.logPath, () => {});
    fs.unlink(handle.sentinelPath, () => {});
    fs.unlink(handle.pidPath, () => {});
  }
}

// xctrace export's XML reuses the previous row's value via `ref="N"` instead of
// repeating identical values verbatim (confirmed live: e.g. power-usage stays at the
// same %/hr across several consecutive rows, and those rows carry `ref=` instead of
// their own `id=`/value) - this resolves those references rather than misreading them
// as zero/missing.
// Same underlying formula Android's own analysis notebook (ebserver/script.ipynb) uses
// for its final cross-platform comparison metric - convert_mah_to_joules(mah, volts) =
// mah * volts * 3.6 - which is arithmetically identical to Energy_Wh * 3600 (both just
// express the same energy via different but equivalent source units: charge x voltage,
// vs. fraction of rated capacity). Trapezoidal integration of the %/hr rate over the
// samples' actual elapsed-time gaps (not an assumed fixed interval) turns the rate
// series back into that Wh figure before applying the same x3600 step.
// Samples land roughly 1s apart during clean/gapless stretches (confirmed live); a gap
// meaningfully wider than that is treated as "interpolated, not directly measured" for
// the coverage figure below. This threshold doesn't change what gets integrated (every
// gap is still linearly interpolated the same way, since some estimate beats none) -
// it only reports how much of the total is a direct reading vs. a guess across a gap,
// so a run with heavy interpolation can be told apart from a cleanly-sampled one.
const GAP_THRESHOLD_SECONDS = 2.0;

function integratePowerTrace(rows, capacityWh) {
  let totalWh = 0;
  let gapSeconds = 0;
  for (let i = 1; i < rows.length; i++) {
    const dt = rows[i].elapsedSeconds - rows[i - 1].elapsedSeconds;
    const dtHours = dt / 3600;
    const avgRatePercentPerHour = (rows[i].powerUsage + rows[i - 1].powerUsage) / 2;
    totalWh += (avgRatePercentPerHour / 100) * capacityWh * dtHours;
    if (dt > GAP_THRESHOLD_SECONDS) gapSeconds += dt;
  }
  const durationSeconds = rows[rows.length - 1].elapsedSeconds - rows[0].elapsedSeconds;
  const totalJoules = totalWh * 3600;
  const avgWatts = durationSeconds > 0 ? totalJoules / durationSeconds : 0;
  const measuredCoveragePct = durationSeconds > 0 ? 100 * (1 - gapSeconds / durationSeconds) : 100;
  return { totalJoules, avgWatts, durationSeconds, measuredCoveragePct };
}

function parseSystemPowerLevelXml(xml) {
  const values = {}; // id -> number
  const rows = [];
  const rowRe = /<row>([\s\S]*?)<\/row>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(xml))) {
    const rowXml = rowMatch[1];
    // Use the row's own absolute start-time, not a running sum of each row's duration.
    // Confirmed live: sampling isn't gapless while the concurrent XCUITest automation
    // is actively driving the screen (setup/navigation contends with the recorder for
    // the device) - a real multi-second gap can sit between two rows whose own
    // durations are both under 100ms. Summing durations silently swallowed that gap
    // instead of reporting it; the absolute timestamp reports it honestly. Sampling is
    // consistently gapless once a test settles into its passive "just play/scroll"
    // measurement phase.
    const startNs = extractField(rowXml, "start-time", values);
    const powerUsage = extractField(rowXml, "percent-per-hour", values);
    if (startNs !== null && powerUsage !== null) {
      rows.push({ elapsedSeconds: startNs / 1e9, powerUsage });
    }
  }
  return rows;
}

function extractField(rowXml, tag, values) {
  const withValue = new RegExp(`<${tag}[^>]*\\bid="(\\d+)"[^>]*>([-0-9.]+)</${tag}>`);
  const withRef = new RegExp(`<${tag}[^>]*\\bref="(\\d+)"`);
  let m = rowXml.match(withValue);
  if (m) {
    const num = parseFloat(m[2]);
    values[m[1]] = num;
    return num;
  }
  m = rowXml.match(withRef);
  if (m && values[m[1]] !== undefined) return values[m[1]];
  return null;
}

async function done(targetDevice, applicationId, mainActivity) { return; }

// --- iOS Specific xcodebuild logic ---

const PROJECT_PATH = path.resolve(__dirname, "../../UserEnergyIOS/UserEnergyIOS.xcodeproj");
const SCHEME = "UserEnergyIOS";
// Pin DerivedData to a fixed path so we can find the .xctestrun deterministically and
// reuse a single build across the whole experiment queue, instead of rebuilding+
// reinstalling for every single run (as `xcodebuild test` would). This must live outside
// the repo/~/Documents: if the project sits under an iCloud-synced folder, codesign fails
// on build products there ("resource fork, Finder information, or similar detritus not
// allowed") because of async iCloud metadata. ~/Library/Developer/Xcode/DerivedData is
// where Xcode itself builds by default and is never iCloud-synced.
const DERIVED_DATA_PATH = path.join(
  require("os").homedir(),
  "Library",
  "Developer",
  "Xcode",
  "DerivedData",
  "UserEnergyIOS-ebserver"
);

let xctestrunPathCache = null;
let buildPromise = null;

async function ensureBuiltForTesting(targetDevice) {
  if (xctestrunPathCache && fs.existsSync(xctestrunPathCache)) {
    return xctestrunPathCache;
  }
  if (!buildPromise) {
    buildPromise = (async () => {
      const command = `xcodebuild build-for-testing -project ${PROJECT_PATH} -scheme ${SCHEME} -destination 'id=${targetDevice}' -derivedDataPath ${DERIVED_DATA_PATH} -allowProvisioningUpdates`;
      console.log(`[iOS Building for Testing]: ${command}`);
      await exec(command, { maxBuffer: 1024 * 1024 * 50 });

      const productsDir = path.join(DERIVED_DATA_PATH, "Build", "Products");
      const xctestrunFile = fs.readdirSync(productsDir).find((f) => f.endsWith(".xctestrun"));
      if (!xctestrunFile) {
        throw new Error("build-for-testing succeeded but no .xctestrun file was found");
      }
      xctestrunPathCache = path.join(productsDir, xctestrunFile);
      return xctestrunPathCache;
    })();
  }
  try {
    return await buildPromise;
  } finally {
    buildPromise = null;
  }
}

// xcodebuild forwards any TEST_RUNNER_<NAME> environment variable it was invoked with
// into the on-device test process's environment as <NAME> (Apple's documented mechanism
// for passing env vars into XCUITest runs on real devices, not just simulators).
function buildEnvPrefix(argsString) {
  if (!argsString) return "";
  const parts = argsString.split("-e ").map((p) => p.trim()).filter(Boolean);
  return parts
    .map((part) => {
      const [key, ...rest] = part.split(" ");
      const value = rest.join(" ").toUpperCase();
      return `TEST_RUNNER_${key.toUpperCase()}="${value}" `;
    })
    .join("");
}

// config.json's function "name" is shared verbatim with Android (passed straight into
// `am instrument -e class ...#<name>`, case-sensitive), so it can't be renamed just to suit
// iOS's camelCase Swift method names. "sendmessage" is a real mismatch this way: naive
// capitalization only gives "testSendmessage", but WhatsApp/Signal/Telegram's actual XCTest
// methods are all `testSendMessage` (confirmed by grepping the .swift files) — so it needs
// an explicit override rather than a smarter general rule (there's no way to infer the
// "Message" word boundary from "sendmessage" alone).
const IOS_METHOD_NAME_OVERRIDES = {
  sendmessage: 'testSendMessage',
};

function toIOSMethodName(name) {
  if (IOS_METHOD_NAME_OVERRIDES[name]) return IOS_METHOD_NAME_OVERRIDES[name];
  // play_video -> testPlayVideo
  return 'test' + name.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

// Same idea as IOS_METHOD_NAME_OVERRIDES, but for the config's class_name: the generic
// `<X>Test -> <X>UITest` rule assumes the same app concept has the same name on both
// platforms. That's false for the notes-taking test — Android's real app is Google Keep
// (class GoogleKeepTest), but Keep isn't available on this iOS device's App Store region,
// so UserEnergyIOSUITests substitutes Apple's built-in Notes app instead, in a class
// actually named NotesUITest. Keeping config.json's shared class_name as "GoogleKeepTest"
// (so Android is untouched) and overriding just the iOS-side translation here.
const IOS_CLASS_NAME_OVERRIDES = {
  GoogleKeepTest: 'NotesUITest',
};

// Android's Util#setupGeneralParameters/#resetDefaultValues (Util.java) have a real iOS
// counterpart now (brightness/theme/saving - see SetGeneralParametersUITest.swift), so
// "Util" is routed there instead of being skipped ("setupGeneralParameters"/
// "resetDefaultValues" both translate cleanly via toIOSMethodName's generic rule).
// "UtilManual" has no iOS equivalent and stays a no-op.
async function startUITest(targetDevice, className, methodName, packageName, suffix, setupArgsString = "") {
  try {
    if (className === "UtilManual") {
        console.log(`[iOS] Skipping Android specific utility setup: ${methodName}`);
        return;
    }

    const iosClassName = className === "Util"
      ? "SetGeneralParametersUITest"
      : className.includes("UITest")
        ? className
        : (IOS_CLASS_NAME_OVERRIDES[className] || className.replace("Test", "UITest"));
    const iosMethodName = toIOSMethodName(methodName);
    const envPrefix = buildEnvPrefix(setupArgsString);

    const xctestrunPath = await ensureBuiltForTesting(targetDevice);
    const destination = `id=${targetDevice}`;

    const command = `${envPrefix}xcodebuild test-without-building -xctestrun "${xctestrunPath}" -destination '${destination}' -only-testing:UserEnergyIOSUITests/${iosClassName}/${iosMethodName}`;

    console.log(`[iOS Executing]: ${command}`);
    const { stdout, stderr } = await exec(command, { maxBuffer: 1024 * 1024 * 20 });

    const csvMatch = stdout.match(/USERENERGY_BATTERY_CSV_BEGIN\r?\n([\s\S]*?)\r?\nUSERENERGY_BATTERY_CSV_END/);
    if (csvMatch) {
      lastBatteryCsv = csvMatch[1] + "\n";
      const rows = csvMatch[1].trim().split("\n");
      const lastPercent = parseInt(rows[rows.length - 1].split(",")[1], 10);
      if (!isNaN(lastPercent) && lastPercent >= 0) {
        lastKnownBatteryPercent = lastPercent;
      }
    }

    if (stdout.includes("** TEST EXECUTE FAILED **") || stdout.includes("TEST FAILED") || stderr.includes("TEST FAILED")) {
      throw new Error("xcodebuild test failed");
    }

  } catch (error) {
    console.error(`Error occurred during iOS test execution: ${error.message}`);
    return "error";
  }
}

module.exports = {
  cleanBatteryStatus,
  getBatteryLevel,
  disableCharging,
  enableCharging,
  isCharging,
  waitUntilDischarging,
  buildOutputDir,
  outputBatteryStatsTo,
  outputBatteryStatsTest,
  pullBatteryManagerApiReadings,
  startBatteryPolling,
  checkPowerTraceSupport,
  startPowerTrace,
  stopAndPullPowerTrace,
  done,
  startUITest,
  connectWifi,
  bootstrapWifiConnections,
  getConnectedDevices,
  isIPad,
};
