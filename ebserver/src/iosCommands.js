const fs = require("fs");
const os = require("os");
const util = require("util");
const exec = util.promisify(require("child_process").exec);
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

async function checkPerfettoSupport(targetDevice = "") { return false; }
async function startPerfettoTrace(targetDevice = "") { return null; }
async function stopAndPullPerfettoTrace(targetDevice = "", pid, dir, counter) { return; }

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

function toIOSMethodName(name) {
  // play_video -> testPlayVideo
  // sendmessage -> testSendMessage
  return 'test' + name.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

async function startUITest(targetDevice, className, methodName, packageName, suffix, setupArgsString = "") {
  try {
    // If it's a utility call from Util or UtilManual (Android specific), skip it on iOS
    if (className === "Util" || className === "UtilManual") {
        console.log(`[iOS] Skipping Android specific utility setup: ${methodName}`);
        return;
    }

    const iosClassName = className.includes("UITest") ? className : className.replace("Test", "UITest");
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
  checkPerfettoSupport,
  startPerfettoTrace,
  stopAndPullPerfettoTrace,
  done,
  startUITest,
  connectWifi,
  bootstrapWifiConnections,
  getConnectedDevices,
};
