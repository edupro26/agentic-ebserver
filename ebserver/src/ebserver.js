console.log("ARGV:", process.argv);

// Last-resort net for a multi-day unattended campaign.
//
// A Node EventEmitter that emits 'error' with no listener rethrows outside any promise
// chain, so it bypasses every try/catch in this codebase. That is how a Meross "Keepalive
// timeout" ended a run on 2026-09-11 and cost 22 hours. Individual emitters are handled at
// their source (see merossCommands), but a library added later could reintroduce it, and
// losing days of device time to a support-service hiccup is far worse than carrying on with
// a loud log. Crashes inside the measurement path are still surfaced: the worker's own
// retry/FAILED-marker logic runs independently of this.
process.on("uncaughtException", (err) => {
  console.error("UNCAUGHT EXCEPTION (continuing):", (err && err.stack) || err);
});
process.on("unhandledRejection", (reason) => {
  console.error("UNHANDLED REJECTION (continuing):", (reason && reason.stack) || reason);
});
const express = require("express");
const cors = require("cors");
const { execSync } = require("child_process");
const path = require("path");
const fs = require("fs");

// ---------------------------------------------------------------------------
// Single-instance guard.
//
// On 2026-11-21 two ebserver processes ran for 2.5 minutes: the watchdog restarted the
// campaign (correctly - it was dead), and a second one was started manually in the belief
// that none was running. Both then drove BOTH phones. The damage is not a crash, which is
// why this needs a guard rather than care: each process keeps its own run counter and writes
// into the same cell directory, so a cell fills up with files whose names look perfectly
// normal. The two affected cells had runs written 5-13 s apart (a Signal run takes minutes,
// and the YouTube clip alone is 15 s) and out of order - run 13 before run 11. Nothing in
// the file set says "invalid"; only the timestamps do. They also fight over one Meross plug,
// so one phone can be measured while the other's power is cut.
//
// Exclusive create is the whole mechanism: whoever makes the file owns the campaign. A
// -Force kill leaves the file behind, so a lock naming a pid that is gone is stale and taken
// over. A pid that is alive but is not an ebserver (the OS recycled the number) is also
// treated as stale, hence the command-line check.
// ---------------------------------------------------------------------------
const LOCK_FILE = path.join(__dirname, "..", "ebserver.lock");

function pidIsLiveEbserver(pid) {
  try {
    process.kill(pid, 0); // signal 0 tests existence, including on Windows
  } catch (err) {
    if (err.code === "ESRCH") return false; // gone
    if (err.code !== "EPERM") return false; // unknown failure: treat as gone
  }
  // The pid exists. Make sure it is actually one of ours before refusing to start -
  // otherwise a recycled pid would block the campaign until someone deleted the file by hand.
  try {
    const out = execSync(
      `powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter \\"ProcessId=${pid}\\").CommandLine"`,
      { encoding: "utf8", timeout: 20000, stdio: ["ignore", "pipe", "ignore"] }
    );
    return /ebserver\.js/i.test(out);
  } catch (_) {
    // Could not ask. Err on the side of not starting a second campaign.
    return true;
  }
}

function acquireSingleInstanceLock() {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      fs.writeFileSync(LOCK_FILE, `${process.pid} ${new Date().toISOString()}\n`, {
        flag: "wx",
      });
      const release = () => {
        try {
          const owner = parseInt(fs.readFileSync(LOCK_FILE, "utf8"), 10);
          if (owner === process.pid) fs.unlinkSync(LOCK_FILE);
        } catch (_) {}
      };
      process.on("exit", release);
      process.on("SIGINT", () => { release(); process.exit(130); });
      process.on("SIGTERM", () => { release(); process.exit(143); });
      return;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const raw = (() => { try { return fs.readFileSync(LOCK_FILE, "utf8"); } catch (_) { return ""; } })();
      const pid = parseInt(raw, 10);
      if (Number.isInteger(pid) && pid !== process.pid && pidIsLiveEbserver(pid)) {
        console.error(
          `REFUSING TO START: ebserver is already running as pid ${pid} ` +
            `(${LOCK_FILE}). Two instances drive the same phones and the same Meross plug, ` +
            `and the cells they write look valid while being interleaved garbage. ` +
            `Stop that process first, or delete the lock file if you are certain it is dead.`
        );
        process.exit(3);
      }
      console.error(
        `Stale lock from pid ${Number.isInteger(pid) ? pid : "?"} (not running) - taking over.`
      );
      try { fs.unlinkSync(LOCK_FILE); } catch (_) {}
    }
  }
  throw new Error(`Could not acquire ${LOCK_FILE} after taking over a stale lock.`);
}

acquireSingleInstanceLock();
const session = require("./session");
const adb = require("./adbCommands");
const ios = require("./iosCommands");
const ui = require("./UIModule");
const deviceConfig = require("./deviceConfig");

const app = express();
app.use(cors());

const timeout_seconds = 120;
let timerObj = {};
function clearTimerObj(device) {
  if (timerObj[device]) {
    clearTimeout(timerObj[device]);
    delete timerObj[device];
  }
}

async function what_now(
  ip,
  device,
  test_type,
  application_id,
  activity,
  timerObj
) {
  await adb.cleanBatteryStatus(ip);
  const [execution, execution_number] = session.getCurrentExecution(
    device,
    test_type
  );
  console.log(
    ` + fetch ${device} ${test_type}, ${execution}, ${execution_number}`
  );
  clearTimerObj(device);
  timerObj[device] = setTimeout(() => {
    console.log(`timeout ${device}-${execution}`);
    done(ip, device, test_type, application_id, activity);
  }, timeout_seconds * 1000);
  return execution;
}

async function logdata(ip, device, test_type, framework, application_id) {
  clearTimerObj(device);
  const [execution, execution_number] = session.getCurrentExecution(
    device,
    test_type
  );
  console.log(
    ` | logdata ${device} ${test_type}, ${execution}, ${execution_number}`
  );
  await adb.outputBatteryStatsTo(
    ip,
    framework,
    execution,
    execution_number,
    application_id
  );
}

async function done(ip, device, test_type, application_id, activity) {
  const [execution, execution_number] = session.getCurrentExecution(
    device,
    test_type
  );
  console.log(
    ` - done ${device} ${test_type}, ${execution}, ${execution_number}`
  );
  session.updateExecution(device, test_type);
  await adb.done(ip, application_id, activity);
}

app.get("/", (req, res) => {
  res.send("index");
});

app.get("/fetch", async (req, res) => {
  let ip = req.ip.includes("::ffff:") ? req.ip.split("::ffff:")[1] : (req.ip === "::1" ? "127.0.0.1" : req.ip);
  if (ip.includes(":")) ip = ip.substring(ip.lastIndexOf(":") + 1);
  ip = ip + ":5555";
  const execution = await what_now(
    ip,
    req.headers.device,
    req.headers.test_type,
    req.headers.application_id,
    req.headers.activity,
    timerObj
  );
  res.send(execution);
});

app.get("/logdata", async (req, res) => {
  let ip = req.ip.includes("::ffff:") ? req.ip.split("::ffff:")[1] : (req.ip === "::1" ? "127.0.0.1" : req.ip);
  if (ip.includes(":")) ip = ip.substring(ip.lastIndexOf(":") + 1);
  ip = ip + ":5555";
  await logdata(
    ip,
    req.headers.device,
    req.headers.test_type,
    req.headers.framework,
    req.headers.application_id
  );
  res.send("done");
});

app.get("/done", async (req, res) => {
  let ip = req.ip.includes("::ffff:") ? req.ip.split("::ffff:")[1] : (req.ip === "::1" ? "127.0.0.1" : req.ip);
  if (ip.includes(":")) ip = ip.substring(ip.lastIndexOf(":") + 1);
  ip = ip + ":5555";

  await logdata(
    ip,
    req.headers.device,
    req.headers.test_type,
    req.headers.framework,
    req.headers.application_id
  );

  await done(
    ip,
    req.headers.device,
    req.headers.test_type,
    req.headers.application_id,
    req.headers.activity
  );

  res.send("");
});

if (process.argv[2] != "-ui") {
  app.listen(3000, () => {
    console.log("Ebserver listening on port " + 3000 + "!");
  });
}

readInput();

async function readInput() {
  let devices = [];
  if (process.argv[2] == "-ui") {
    console.log(">> Running UI Queue Mode");
    let isIOS = process.argv.includes("--ios");

    if (isIOS) {
      console.log(">> Running iOS UI Queue Mode");
      // --device <UDID> still overrides, but by default we auto-detect the connected device.
      const deviceIdx = process.argv.indexOf("--device");
      if (deviceIdx !== -1 && process.argv.length > deviceIdx + 1) {
        devices = [process.argv[deviceIdx + 1]];
      } else {
        console.log(">> No --device given, auto-detecting connected iOS device...");
        devices = await ios.getConnectedDevices();
        if (devices.length === 0) {
          console.error("❌ ERROR: No paired, connected iOS device found. Connect and pair one, or specify --device <UDID>.");
          process.exit(1);
        }
        if (devices.length > 1) {
          console.log(`>> Multiple iOS devices found (${devices.join(", ")}); using the first one. Pass --device <UDID> to pick a specific one.`);
          devices = [devices[0]];
        }
      }
    } else {
      await adb.bootstrapWifiConnections();
      devices = await adb.getConnectedDevices();
      if (devices.length === 0) {
        console.error("No Android devices connected.");
        process.exit(1);
      }
      // Drop phones parked in devices.json. This has to come AFTER the bootstrap, because
      // the bootstrap is what turns a cable-attached phone into a wifi device id.
      const attached = devices.length;
      devices = deviceConfig.filterActive(devices);
      if (devices.length === 0) {
        console.error(
          `No Android devices left to measure: all ${attached} attached device(s) are ` +
            `marked "active": false in ${deviceConfig.CONFIG_FILE}.`
        );
        process.exit(1);
      }
    }
    
    console.log(">> Running UI Mode on devices:", devices);

    // Check for the -i (install) flag
    if (process.argv[3] == "-i") {
      console.log(">> Installing UserEnergy App via Gradle...");

      try {
        const projectRoot = path.resolve(__dirname, '../../UserEnergy');
        console.log(`-- Project root detected at: ${projectRoot}`);

        //Change based on the OS
        const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
        console.log(`-- Using Gradle command: ${gradlew}`);

        const gradleOptions = {
          cwd: projectRoot,
          stdio: 'inherit'
        };

        // Install the main debug APK
        console.log(`\n-- Running: ${gradlew} installDebug`);
        execSync(`${gradlew} installDebug`, gradleOptions);
        console.log(">> Main app installed successfully.");

        // Install the test APK
        console.log(`\n-- Running: ${gradlew} installDebugAndroidTest`);
        execSync(`${gradlew} installDebugAndroidTest`, gradleOptions);
        console.log(">> Test app installed successfully.");

        console.log("\n✅ All APKs installed!");

      } catch (error) {
        console.error("\n❌ ERROR: Gradle installation failed.");
        process.exit(1);
      }
    }
    ui.run(process.argv, devices);

  } else {
    let ip = await adb.connectWifi();
    if (ip == "error") {
      process.exit(1);
    }
    console.log(">> Running Individual Executions Mode");
  }
}
