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
  const baseDir = "../experiment-results";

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
let xctraceDeviceIdCache = {};

async function resolveXctraceDeviceId(targetDevice) {
  if (xctraceDeviceIdCache[targetDevice] !== undefined) return xctraceDeviceIdCache[targetDevice];
  try {
    const tmpJsonPath = path.join(os.tmpdir(), `devicectl-name-${Date.now()}.json`);
    await exec(`xcrun devicectl list devices --json-output "${tmpJsonPath}"`);
    const data = JSON.parse(fs.readFileSync(tmpJsonPath, "utf8"));
    fs.unlink(tmpJsonPath, () => {});
    const devices = (data.result && data.result.devices) || [];
    const match = devices.find((d) => d.identifier === targetDevice);
    const deviceName = match?.deviceProperties?.name;
    if (!deviceName) {
      xctraceDeviceIdCache[targetDevice] = null;
      return null;
    }

    const { stdout } = await exec(`xcrun xctrace list devices`);
    // Only the "== Devices ==" section (before "Devices Offline"/"Simulators") is
    // actually reachable for recording.
    const onlineSection = stdout.split(/==\s*Devices Offline\s*==/)[0];
    const escaped = deviceName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Format is "Name (osVersion) (UDID)" - two parenthetical groups, not one.
    const re = new RegExp(`${escaped}\\s*\\([^)]*\\)\\s*\\(([0-9A-Fa-f-]+)\\)`, "m");
    const m = onlineSection.match(re);
    xctraceDeviceIdCache[targetDevice] = m ? m[1] : null;
    return xctraceDeviceIdCache[targetDevice];
  } catch (_) {
    xctraceDeviceIdCache[targetDevice] = null;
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

async function checkPowerTraceSupport(targetDevice = "") {
  const xctraceId = await resolveXctraceDeviceId(targetDevice);
  return !!xctraceId;
}

async function startPowerTrace(targetDevice = "", className = "") {
  const processName = IOS_POWER_TRACE_PROCESS_NAME[className];
  if (!processName) return null;

  const xctraceId = await resolveXctraceDeviceId(targetDevice);
  if (!xctraceId) return null;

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
    const xctracePid = fs.existsSync(handle.pidPath) ? parseInt(fs.readFileSync(handle.pidPath, "utf8").trim(), 10) : null;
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
    const csvLines = ["elapsed_seconds,power_usage_percent_per_hour"];
    for (const row of rows) {
      csvLines.push(`${row.elapsedSeconds.toFixed(3)},${row.powerUsage.toFixed(6)}`);
    }
    fs.writeFileSync(`${dir}/powertrace-${counter}.csv`, csvLines.join("\n") + "\n");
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

async function startUITest(targetDevice, className, methodName, packageName, suffix, setupArgsString = "") {
  try {
    // If it's a utility call from Util or UtilManual (Android specific), skip it on iOS
    if (className === "Util" || className === "UtilManual") {
        console.log(`[iOS] Skipping Android specific utility setup: ${methodName}`);
        return;
    }

    const iosClassName = className.includes("UITest")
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
