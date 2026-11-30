const fs = require("fs");
const os = require("os");
const path = require("path");
const util = require("util");
const exec = util.promisify(require("child_process").exec);

// Returns true when the dump landed with usable content. The shell redirect creates the
// file even when dumpsys fails, so a bad dump otherwise leaves a valid-looking empty file.
async function runCommand(command, targetDevice, dir, fileName) {
  const outPath = `${dir}/${command.name}-${fileName}`;
  try {
    await exec(
      `adb ${getTarget(targetDevice)} shell dumpsys ${command.name} ${
        command.params
      } > ${outPath}`
    );
  } catch (error) {
    console.error(
      `❌ ERROR EXECUTING ${command.name} ON ${targetDevice}: ${error.message}`
    );
    return false;
  }

  const size = fs.existsSync(outPath) ? fs.statSync(outPath).size : 0;
  if (size === 0) {
    console.error(
      `❌ ${command.name} produced an EMPTY dump on ${targetDevice} -> ${outPath}`
    );
    return false;
  }

  // dumpsys reports a missing target on stdout with exit 0, so it has to be caught here.
  const head = fs.readFileSync(outPath, "utf8").slice(0, 200);
  if (/^No process found/i.test(head.trim())) {
    console.error(
      `❌ ${command.name} found no such process on ${targetDevice} (${command.params}) -> ${outPath}`
    );
    return false;
  }

  return true;
}

async function connectWifi() {
  try {
    const deviceCmd = await exec("adb devices");
    const strDev = deviceCmd.stdout.toString();
    const numDevices = strDev.split("\n").length - 3;

    if (numDevices > 1) {
      console.error(
        "More than one device connected. Make sure that there is only one device."
      );
      return "error";
    }

    const ipCmd = await exec("adb shell ip addr show wlan0");
    const ipRegex = /inet (\d+\.\d+\.\d+\.\d+)/;
    const ipMatch = ipCmd.stdout.toString().match(ipRegex);

    if (!ipMatch) {
      console.error(
        "Unable to extract WiFi IP address from the adb shell command output"
      );
      return "error";
    }

    const ip = ipMatch[1];
    console.log("Device IP Address: " + ip);
    await exec(`adb connect ${ip}:5555`);
    return ip;
  } catch (error) {
    console.error("Error running adb shell command:", error);
    return "error";
  }
}

async function bootstrapWifiConnections() {
  try {
    const deviceCmd = await exec("adb devices");
    const lines = deviceCmd.stdout.toString().split("\n");
    const usbDevices = [];
    
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.endsWith("device")) {
        const deviceId = line.split("\t")[0];
        // If it doesn't have a colon and isn't an emulator, it's a USB device
        if (!deviceId.includes(":") && !deviceId.startsWith("emulator-")) {
           usbDevices.push(deviceId);
        }
      }
    }

    if (usbDevices.length === 0) {
      return;
    }

    console.log(`Bootstrapping WiFi for ${usbDevices.length} USB device(s)...`);
    
    for (const serial of usbDevices) {
      try {
        await exec(`adb -s ${serial} tcpip 5555`);
        await new Promise(r => setTimeout(r, 2000)); // wait for adbd to restart
        
        const ipCmd = await exec(`adb -s ${serial} shell ip addr show wlan0`);
        const ipMatch = ipCmd.stdout.toString().match(/inet (\d+\.\d+\.\d+\.\d+)/);
        
        if (ipMatch) {
          const ip = ipMatch[1];
          console.log(`Connecting to ${ip}:5555...`);
          await exec(`adb connect ${ip}:5555`);
        } else {
          console.error(`Could not find WiFi IP for ${serial}. Make sure WiFi is turned on.`);
        }
      } catch (e) {
        console.error(`Error bootstrapping ${serial}:`, e.message);
      }
    }
  } catch (error) {
    console.error("Error running adb devices for bootstrap:", error);
  }
}

async function getConnectedDevices() {
  try {
    const deviceCmd = await exec("adb devices");
    const lines = deviceCmd.stdout.toString().split("\n");
    const wifiDevices = [];
    const usbDevices = [];
    
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.endsWith("device")) {
        const id = line.split("\t")[0];
        if (id.includes(":") || id.startsWith("emulator-")) {
          wifiDevices.push(id);
        } else {
          usbDevices.push(id);
        }
      }
    }
    
    // Favor WiFi/Emulator devices over raw USB to avoid duplicate runs
    if (wifiDevices.length > 0) {
      return wifiDevices;
    }
    return usbDevices;
  } catch (error) {
    console.error("Error running adb devices:", error);
    return [];
  }
}

function getTarget(targetDevice) {
  return targetDevice === "" ? " " : ` -s ${targetDevice} `;
}

/**
 * Returns an app to a cold state after a failed run.
 *
 * Only ever called off the measured path. Uses `am force-stop`, NOT `pm clear`: clearing
 * app data would sign the account out of Signal, WhatsApp and Telegram and end the campaign
 * until someone logged each one back in by hand. force-stop drops the process and its
 * activity stack, which is exactly enough to discard a modal left open by a broken run,
 * while keeping the login, the chat history and the test fixtures intact.
 */
async function forceStopApp(targetDevice = "", applicationId = "") {
  if (!applicationId) return;
  try {
    await exec(
      `adb ${getTarget(targetDevice)} shell am force-stop ${applicationId}`
    );
  } catch (error) {
    // Never fatal: this is recovery, and the run it belongs to has already failed.
    console.error(
      `could not force-stop ${applicationId} on ${targetDevice || "default"}: ${error.message}`
    );
  }
}

async function cleanBatteryStatus(targetDevice = "") {
  try {
    await exec(
      `adb ${getTarget(targetDevice)} shell dumpsys procstats --clear`
    );
    await exec(
      `adb ${getTarget(targetDevice)} shell dumpsys batterystats --reset`
    );
  } catch (error) {
    console.log(`ERROR CLEANING STATUS ${targetDevice}`);
  }
}

async function getBatteryLevel(targetDevice = "") {
  try {
    const { stdout } = await exec(`adb ${getTarget(targetDevice)} shell dumpsys battery`);
    const match = stdout.match(/level:\s*(\d+)/);
    if (match) {
      return parseInt(match[1], 10);
    }
    return 100;
  } catch (error) {
    console.log(`ERROR GETTING BATTERY LEVEL ${targetDevice}`);
    return 100;
  }
}

async function disableCharging(targetDevice = "") {
  try {
    await exec(`adb ${getTarget(targetDevice)} shell dumpsys battery unplug`);
  } catch (error) {
    console.log(`ERROR DISABLING CHARGING ${targetDevice}`);
  }
}

async function enableCharging(targetDevice = "") {
  try {
    await exec(`adb ${getTarget(targetDevice)} shell dumpsys battery reset`);
  } catch (error) {
    console.log(`ERROR ENABLING CHARGING ${targetDevice}`);
  }
}

async function isCharging(targetDevice = "") {
  try {
    const { stdout } = await exec(
      `adb ${getTarget(targetDevice)} shell dumpsys battery`
    );
    return /(AC|USB|Wireless) powered:\s*true/.test(stdout);
  } catch (error) {
    console.log(`ERROR READING POWER STATE ${targetDevice}`);
    return false;
  }
}

/**
 * Blocks until the platform stops reporting an attached power source.
 *
 * Cutting a smart plug takes effect in the battery service only after ~15-25s. Anything
 * configured in that window is applied while the OS still believes it is charging, and
 * Android refuses to enter battery saver in that state - so a "saving-on" experiment would
 * silently run with battery saver off.
 */
// 60s proved too tight: 124 setup failures in the Sep campaign were "battery saver cannot
// engage while the device is charging", i.e. the wait gave up and configuration ran anyway.
// Cutting mains normally registers in ~20s, so 180s is generous headroom without risking a
// stall - the queue only pays it when something is genuinely wrong.
async function waitUntilDischarging(targetDevice = "", timeoutMs = 180000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (!(await isCharging(targetDevice))) {
      const waited = ((Date.now() - startedAt) / 1000).toFixed(0);
      console.log(
        `[Device: ${targetDevice || "default"}] On battery after ${waited}s.`
      );
      return true;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.error(
    `⚠️  [Device: ${targetDevice || "default"}] Still reports charging after ${timeoutMs / 1000}s. ` +
      `Check that the plug actually controls this device's charger - battery saver cannot ` +
      `engage and energy data will reflect a charging device.`
  );
  return false;
}

/**
 * Re-establishes a dropped adb-over-WiFi link and retries the command.
 *
 * A WiFi adb connection drops occasionally (router hiccup, device sleep). Any unguarded
 * exec then throws "device offline", and because buildOutputDir sits on the hot path of
 * every run, that single failure propagated to UIModule's top-level catch and killed a
 * multi-day campaign. Reconnecting and retrying turns a fatal drop into a pause.
 */
async function withReconnect(targetDevice, fn, attempts = 4) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const offline = /device offline|device .*not found|no devices\/emulators/i.test(
        `${err.message || ""}${err.stderr || ""}`
      );
      if (!offline || i === attempts - 1) throw err;
      console.error(
        `⚠️  adb link to ${targetDevice || "default"} dropped - reconnecting (${i + 1}/${attempts - 1})...`
      );
      try {
        if (targetDevice && targetDevice.includes(":")) {
          await exec(`adb disconnect ${targetDevice}`).catch(() => {});
          await exec(`adb connect ${targetDevice}`);
        } else {
          await exec("adb reconnect").catch(() => {});
        }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
    }
  }
  throw lastErr;
}

async function buildOutputDir(targetDevice = "", framework, currentTest) {
  const device = await withReconnect(targetDevice, () =>
    exec("adb" + getTarget(targetDevice) + " shell getprop ro.product.model")
  );
  const deviceName = device.stdout.trim().replace(/ /g, "-");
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

async function outputBatteryStatsTo(
  targetDevice = "",
  framework,
  currentTest,
  counter,
  packageName
) {
  const dir = await buildOutputDir(targetDevice, framework, currentTest);
  const fileName = `${counter}.txt`;

  const meminfo = { name: "meminfo", params: `${packageName} -d` };
  const batterystats = { name: "batterystats", params: "" };
  const procstats = { name: "procstats", params: "--hours 1" };

  // meminfo is supplementary: some tests (FlashlightTest) finish their activity and the
  // instrumentation process is gone before the dump runs. That must not invalidate a run
  // whose energy data - batterystats, procstats, perfetto, batterymanager - is complete.
  const meminfoOk = await runCommand(meminfo, targetDevice, dir, fileName);
  if (!meminfoOk) {
    console.log(
      `   (meminfo unavailable for ${fileName} - process already exited; energy data unaffected)`
    );
  }

  const energyOk = [
    await runCommand(batterystats, targetDevice, dir, fileName),
    await runCommand(procstats, targetDevice, dir, fileName),
  ].every(Boolean);

  if (!energyOk) {
    console.error(
      `⚠️  [${targetDevice || "default"}] Incomplete ENERGY data for ${dir}/*-${fileName}`
    );
  }
  return energyOk;
}

// Pulls the second, independent energy reading BaseWriteTest.java captures in-process
// via the BatteryManager API (see its comment for why: cross-checking against this
// same file's sysfs-based startBatteryPolling). The on-device file uses a fixed name
// and gets overwritten every run, so it's pulled and renamed into the per-run output
// dir immediately, then removed on-device so a failed pull next time can't silently
// reuse stale data.
//
// Plain `adb pull` on /sdcard/Android/data/<pkg>/... fails on Android 11+: that path is
// restricted at the FUSE layer so the adb shell user can no longer read another app's
// external-files dir directly, even though it looks like ordinary external storage.
// `run-as <pkg>` switches to the (debuggable) app's own UID first, which always has
// full access to its own files, then `cat` streams the bytes back over the adb
// connection for the host shell to redirect into a local file.
async function pullBatteryManagerApiReadings(
  targetDevice = "",
  framework,
  currentTest,
  counter,
  packageName
) {
  const dir = await buildOutputDir(targetDevice, framework, currentTest);
  const remotePath = `/sdcard/Android/data/${packageName}/files/battery_manager_readings.csv`;
  const localPath = `${dir}/batterymanager-api-${counter}.csv`;
  try {
    // `adb pull`, not `run-as ... cat`. run-as drops to the app's uid, which cannot read
    // its OWN external files directory through the shell's FUSE view - every attempt
    // returned "Permission denied". The error text went to stdout, through the `>`
    // redirect, and landed in the CSV, so the file existed, was non-empty, and looked
    // fine; the catch below never even fired. Result: this entire data source was empty
    // for the whole project - 0 files pulled across 43,509 runs on two devices - while
    // the log said "ok if this run didn't produce any" every single time.
    //
    // The adb shell user has its own grant for /sdcard/Android/data on Android 11+, so a
    // plain pull works, writes nothing on failure, and exits non-zero when it fails.
    await exec(`adb ${getTarget(targetDevice)} pull "${remotePath}" "${localPath}"`);
    await exec(`adb ${getTarget(targetDevice)} shell rm -f "${remotePath}"`);
  } catch (error) {
    console.log(`No BatteryManager API readings to pull from ${targetDevice} (ok if this run didn't produce any)`);
    try {
      if (fs.existsSync(localPath) && fs.statSync(localPath).size === 0) {
        fs.unlinkSync(localPath);
      }
    } catch (_) {}
  }
}

// Pulls the screenshot / window-hierarchy / summary that FailureCapture writes on the
// device when an instrumentation test fails.
//
// Without this, a failed run reaches the host as a single line of text. The campaign logged
// 21,600 retries whose only description was "Could not find the first chat item." - which
// equally describes an app still loading, an EU consent dialog, a logged-out session, and an
// anti-automation block. Those need different fixes, and the device-side evidence is gone the
// moment the next attempt starts.
//
// Named per attempt, so a run that failed twice and then passed keeps both pieces of
// evidence rather than overwriting them. Returns the number of files retrieved.
async function pullFailureCapture(
  targetDevice = "",
  framework,
  currentTest,
  counter,
  attempt,
  packageName
) {
  const dir = await buildOutputDir(targetDevice, framework, currentTest);
  const remoteDir = `/sdcard/Android/data/${packageName}/files`;
  const target = getTarget(targetDevice);
  const names = ["failure.txt", "failure.xml", "failure.png"];

  let pulled = 0;
  for (const name of names) {
    const ext = name.split(".").pop();
    const localPath = `${dir}/failure-${counter}-attempt${attempt}.${ext}`;
    try {
      // `adb pull` rather than `run-as ... cat > file`. The first 693 captures taken with
      // the cat form each contained the single line
      //   cat: /sdcard/Android/data/.../failure.txt: Permission denied
      // because run-as drops to the app's uid, which cannot read its own external files
      // directory through the shell's FUSE view. The message arrived on stdout, so the
      // redirect wrote it into the file and the size check below passed it as a good pull.
      // pull also avoids the pty that would corrupt the PNG's line endings.
      await exec(`adb ${target} pull "${remoteDir}/${name}" "${localPath}"`);
      if (fs.existsSync(localPath) && fs.statSync(localPath).size > 0) {
        pulled++;
      } else if (fs.existsSync(localPath)) {
        fs.unlinkSync(localPath);
      }
    } catch (_) {
      try {
        if (fs.existsSync(localPath) && fs.statSync(localPath).size === 0) {
          fs.unlinkSync(localPath);
        }
      } catch (_) {}
    }
    // Remove it either way: a capture left behind would be pulled again by a later,
    // unrelated failure and point at the wrong screen.
    try {
      await exec(`adb ${target} shell rm -f "${remoteDir}/${name}"`);
    } catch (_) {}
  }

  if (pulled > 0) {
    console.log(
      `   captured failure evidence -> failure-${counter}-attempt${attempt}.* (${pulled} file(s)) in ${dir}`
    );
  }
  return pulled;
}

// Helper function to ensure a directory exists
function createDirIfNotExists(fs, dir) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, {recursive: true});
  }
}

async function outputBatteryStatsTest(
  framework,
  currentTest,
  counter,
  packageName
) {
  outputBatteryStatsTo("", framework, currentTest, counter, packageName);
}

async function startApp(targetDevice, applicationId, mainActivity) {
  try {
    await exec(
      "adb" +
        getTarget(targetDevice) +
        " shell am start -n " +
        applicationId +
        "/" +
        mainActivity
    );
  } catch (error) {
    console.log(`ERROR STARTING APP ${targetDevice}`);
  }
}

async function startUITest(
  targetDevice,
  className,
  methodName,
  packageName,
  suffix,
  setupArgsString = ""
) {
  try {
    const command = `adb ${getTarget(targetDevice)} shell am instrument -w -e debug false ${setupArgsString} -e class ${packageName}.${className}#${methodName} ${packageName}.${suffix}/androidx.test.runner.AndroidJUnitRunner`;
    console.log(command);
    const { stdout } = await exec(command);

    if (stdout.includes("FAILURES!!!")) {
      throw new Error(stdout);
    }

    // A class#method that matches nothing still exits 0 and prints "OK (0 tests)", which is
    // otherwise indistinguishable from a passing run - the experiment would measure nothing.
    if (/OK \(0 tests?\)/.test(stdout) || /Tests run:\s*0\b/.test(stdout)) {
      throw new Error(
        `no tests matched ${packageName}.${className}#${methodName} - check the class and method names in config.json (they are case-sensitive)`
      );
    }
  } catch (error) {
    console.error(`Error occurred during test execution: ${error.message}`);
    return "error";
  }
}

async function killApp(targetDevice, applicationId) {
  try {
    await exec(
      "adb" + getTarget(targetDevice) + " shell pm clear " + applicationId
    );
  } catch (error) {
    console.log(`ERROR KILLING APP ${targetDevice} ${applicationId}`);
  }
}

async function done(targetDevice, applicationId, mainActivity) {
  await killApp(targetDevice, applicationId);
  await startApp(targetDevice, applicationId, mainActivity);
}



// ============================================================
// BATTERY MANAGER POLLING
// ============================================================

async function startBatteryPolling(targetDevice = "") {
  const samples = [];
  let active = true;

  const poll = async () => {
    while (active) {
      const timestamp = Date.now();
      try {
        const { stdout } = await exec(
          `adb ${getTarget(targetDevice)} shell "cat /sys/class/power_supply/battery/current_now /sys/class/power_supply/battery/voltage_now"`
        );
        const [line1, line2] = stdout.trim().split("\n");
        const currentUa = parseInt(line1, 10);
        const voltageUv = parseInt(line2, 10);
        if (!isNaN(currentUa) && !isNaN(voltageUv)) {
          samples.push({ timestamp, currentUa, voltageUv });
        }
      } catch (_) {}
      await new Promise((r) => setTimeout(r, 1000));
    }
  };

  const loopPromise = poll();

  return {
    stop: async (dir, counter) => {
      active = false;
      await loopPromise;
      if (samples.length === 0) return;
      const header = "timestamp_ms,current_ua,voltage_uv,power_mw";
      const rows = samples.map(({ timestamp, currentUa, voltageUv }) => {
        // uA * uV = pW, so /1e9 gives mW. The previous /1e12 yielded watts under a
        // "power_mw" header - every recorded power figure was 1000x too small.
        // Sign is preserved: negative means the battery is discharging.
        const powerMw = ((currentUa * voltageUv) / 1e9).toFixed(3);
        return `${timestamp},${currentUa},${voltageUv},${powerMw}`;
      });
      fs.writeFileSync(
        `${dir}/batterymanager-${counter}.csv`,
        [header, ...rows].join("\n")
      );
    },
  };
}

// ============================================================
// PERFETTO TRACING
// ============================================================

// The traced daemon runs as its own user and cannot read files adb pushes into
// /data/local/tmp (errno 13), so the trace never started. These two directories are the
// ones Perfetto guarantees itself access to.
const PERFETTO_TRACE_PATH = "/data/misc/perfetto-traces/userenergy_trace.pb";
const PERFETTO_CONFIG_PATH = "/data/misc/perfetto-configs/userenergy_perfetto.pbtx";

const PERFETTO_CONFIG = [
  "buffers { size_kb: 32768 fill_policy: RING_BUFFER }",
  "data_sources {",
  "  config {",
  '    name: "android.power"',
  "    android_power_config {",
  "      battery_poll_ms: 500",
  "      battery_counters: BATTERY_COUNTER_CAPACITY_PERCENT",
  "      battery_counters: BATTERY_COUNTER_CHARGE",
  "      battery_counters: BATTERY_COUNTER_CURRENT",
  "      battery_counters: BATTERY_COUNTER_VOLTAGE",
  "      collect_power_rails: true",
  "    }",
  "  }",
  "}",
].join("\n");

// Generic power-trace interface (shared with iosCommands.js's xctrace-based
// implementation) - Android's is backed by Perfetto specifically.
async function checkPowerTraceSupport(targetDevice = "") {
  try {
    // ODPM (On-Device Power Monitor) power rail tracing is available on Pixel devices with Tensor chips
    const { stdout } = await exec(
      `adb ${getTarget(targetDevice)} shell getprop ro.soc.manufacturer`
    );
    return stdout.trim().toLowerCase() === "google";
  } catch (_) {
    return false;
  }
}

async function startPowerTrace(targetDevice = "") {
  try {
    // os.tmpdir() rather than a hardcoded /tmp, which is not a valid path on Windows.
    const tmpPath = path.join(os.tmpdir(), `userenergy_perfetto_${Date.now()}.pbtx`);
    fs.writeFileSync(tmpPath, PERFETTO_CONFIG);
    await exec(
      `adb ${getTarget(targetDevice)} push ${tmpPath} ${PERFETTO_CONFIG_PATH}`
    );
    fs.unlinkSync(tmpPath);

    const { stdout } = await exec(
      `adb ${getTarget(targetDevice)} shell "perfetto --background --txt -o ${PERFETTO_TRACE_PATH} -c ${PERFETTO_CONFIG_PATH}"`
    );
    return stdout.trim();
  } catch (error) {
    console.log(`ERROR STARTING PERFETTO TRACE ${targetDevice}: ${error.message}`);
    return null;
  }
}

async function stopAndPullPowerTrace(targetDevice = "", pid, dir, counter) {
  if (!pid) return;
  try {
    await exec(
      `adb ${getTarget(targetDevice)} shell "kill -SIGTERM ${pid} 2>/dev/null || true"`
    );
    await new Promise((r) => setTimeout(r, 2000));
    const localTrace = `${dir}/perfetto-${counter}.pb`;
    await exec(
      `adb ${getTarget(targetDevice)} pull ${PERFETTO_TRACE_PATH} "${localTrace}"`
    );

    // A failed pull still leaves the previous run's file in place, so check it landed.
    const size = fs.existsSync(localTrace) ? fs.statSync(localTrace).size : 0;
    if (size === 0) {
      console.error(
        `❌ Perfetto trace missing or empty on ${targetDevice} -> ${localTrace}`
      );
      return false;
    }
    // Remove it so the next run cannot silently re-pull this same trace.
    await exec(
      `adb ${getTarget(targetDevice)} shell rm -f ${PERFETTO_TRACE_PATH}`
    );
    return true;
  } catch (error) {
    console.error(`❌ ERROR STOPPING PERFETTO TRACE ${targetDevice}: ${error.message}`);
    return false;
  }
}

function extractParamsFromMethodName(methodName) {
  const parts = methodName.split("_");
  const params = {};

  parts.forEach((part) => {
    if (part.includes("-")) {
      const [key, value] = part.split("-");
      params[key] = value;
    }
  });

  return params;
}

module.exports = {
  cleanBatteryStatus,
  getBatteryLevel,
  disableCharging,
  enableCharging,
  withReconnect,
  isCharging,
  waitUntilDischarging,
  buildOutputDir,
  outputBatteryStatsTo,
  outputBatteryStatsTest,
  pullBatteryManagerApiReadings,
  pullFailureCapture,
  forceStopApp,
  startBatteryPolling,
  checkPowerTraceSupport,
  startPowerTrace,
  stopAndPullPowerTrace,
  done,
  startUITest,
  connectWifi,
  bootstrapWifiConnections,
  getConnectedDevices,
};
