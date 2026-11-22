const { networkInterfaces } = require("os");
const adbCommands = require("./adbCommands");
const iosCommands = require("./iosCommands");
const fs = require("fs");
const path = require("path");
const Joi = require("joi");

const deviceConfig = require("./deviceConfig");

// The app each test drives, so a failed run can be reset.
//
// The queue cannot answer this: every entry's env.packageName is the measurement app
// (pt.ulisboa.ciencias.userenergy), because that is whose instrumentation runs and whose
// external files dir the capture is read from. The app actually being measured is a private
// constant inside each test class, so this mirrors those constants - keep it in step when a
// test is added. Values copied from *_PACKAGE_NAME in app/src/androidTest.
//
// A test with no entry drives no third-party app (FlashlightTest, ChangeTextBehaviorTest)
// and needs no reset.
const APP_UNDER_TEST = {
  SignalTest: "org.thoughtcrime.securesms",
  WhatsAppTest: "com.whatsapp",
  TelegramTest: "org.telegram.messenger",
  InstagramTest: "com.instagram.android",
  TikTokTest: "com.zhiliaoapp.musically",
  YouTubeTest: "com.google.android.youtube",
  GoogleKeepTest: "com.google.android.keep",
};

// Default queue, used by any device that devices.json does not give one of its own.
const QUEUE_FILENAME = "experiments_queue.json";

const CHARGE_CEILING_PERCENT = 85;

async function run(args, devices = [""]) {
  console.log("Inside ui.run", args, devices);
  try {
    let experimentsQueue = [];
    const failedRuns = [];
    const useMeross = !(args.includes('--no-meross') || process.env.USE_MEROSS === 'false');
    const meross = useMeross ? require("./merossCommands") : null;
    const isIOS = args.includes('--ios');
    const adb = isIOS ? iosCommands : adbCommands;

    // iOS-only rep count override, e.g. `--reps 3` for a bounded first real pass instead of
    // committing to config.json's exec_start/exec_end (shared with Android - changing that
    // directly would also change Android's rep count on its own campaigns).
    const repsIdx = args.indexOf('--reps');
    const repsOverride = isIOS && repsIdx !== -1 && args.length > repsIdx + 1
      ? parseInt(args[repsIdx + 1], 10)
      : null;

    // Setup graceful exit
    process.on('SIGINT', async () => {
      console.log("\n[SIGINT] Interrupted by user. Cleaning up...");
      if (useMeross) {
        // Every device's own plug. With one plug this is the old single call; with two,
        // restoring only one of them leaves the other phone discharging unattended, which
        // is how a phone was once found at 4% after eight hours.
        for (const d of devices) {
          try {
            console.log(`Turning Meross plug ON for ${deviceConfig.labelFor(d)} before exiting...`);
            await meross.turnPlugOn(d);
          } catch (err) {
            console.error(`Failed to turn plug on for ${deviceConfig.labelFor(d)} during cleanup:`, err);
          }
        }
      } else {
        // Without Meross the charging state is faked through the platform layer, so it
        // has to be released here or the device stays stuck "unplugged" after Ctrl+C.
        try {
          console.log("Restoring charging state before exiting...");
          for (const d of devices) await adb.enableCharging(d);
        } catch (err) {
          console.error("Failed to restore charging during cleanup:", err);
        }
      }
      console.log("Cleanup complete. Exiting.");
      process.exit(1);
    });

    // ============================================================
    // PHASE 1: PREPARATION
    // Check if the queue file exists. If not, generate it.
    // ============================================================

    if (fs.existsSync(QUEUE_FILENAME)) {
      console.log(`\nFound existing '${QUEUE_FILENAME}'. Loading experiments from file...`);
      const fileContent = fs.readFileSync(QUEUE_FILENAME, "utf8");
      experimentsQueue = JSON.parse(fileContent);
      console.log(`Loaded ${experimentsQueue.length} experiments to run.\n`);
    } else {
      console.log(`\n'${QUEUE_FILENAME}' not found. Generating from config...`);
      try {
          experimentsQueue = generateExperimentsQueue(isIOS);
          console.log(`Generation complete.`);
      } catch (err) {
          console.log("Error generating queue:", err);
          throw err;
      }

      if (repsOverride) {
        experimentsQueue.forEach((e) => {
          e.execution.runRange = { start: 1, end: repsOverride };
        });
        console.log(`>> --reps override: running ${repsOverride} rep(s) per experiment instead of config.json's default.`);
      }

      fs.writeFileSync(QUEUE_FILENAME, JSON.stringify(experimentsQueue, null, 2), "utf8");
      console.log(`Generated and saved ${experimentsQueue.length} experiments to '${QUEUE_FILENAME}'.`);
      console.log(`Starting execution now...\n`);
    }

    // ============================================================
    // PHASE 2: EXECUTION
    // Iterate through the loaded queue and run ADB commands
    // ============================================================

    async function worker(device) {
      let completedCount = 0;
      const powerTraceSupported = await adb.checkPowerTraceSupport(device);
      console.log(`[Device: ${device || 'default'}] Power trace: ${powerTraceSupported ? 'supported' : 'not supported'}`);

      // No iPad model has a rear camera flash, so FlashlightTest can't produce meaningful
      // data there (confirmed live - the torch button does nothing on an iPad). The queue
      // is shared across every device in a multi-device run, so this filters per-device
      // rather than globally, in case a future run mixes an iPad with a flash-capable
      // iPhone/Android device.
      const skipFlashlight = isIOS && (await iosCommands.isIPad(device));
      if (skipFlashlight) {
        console.log(`[Device: ${device || 'default'}] Detected iPad - skipping FlashlightTest (no rear flash hardware).`);
      }
      // A device may work through a queue of its own. Sharing one queue is right for a
      // cross-device comparison - both phones collect the same cells - but wrong as soon as
      // one phone is finishing a campaign while the other collects a new condition, which
      // is otherwise inexpressible: every worker would re-walk the same 1,455 cells.
      let baseQueue = experimentsQueue;
      const ownQueueFile = deviceConfig.queueFileFor(device);
      if (ownQueueFile && ownQueueFile !== QUEUE_FILENAME) {
        if (!fs.existsSync(ownQueueFile)) {
          // Falling back to the shared queue here would quietly collect 1,455 cells of the
          // wrong thing on this phone, so refuse instead.
          throw new Error(
            `${deviceConfig.labelFor(device)} (${device}) is configured to run "${ownQueueFile}" ` +
              `in ${deviceConfig.CONFIG_FILE}, but that file does not exist in ${process.cwd()}.`
          );
        }
        baseQueue = JSON.parse(fs.readFileSync(ownQueueFile, "utf8"));
        console.log(
          `[Device: ${device || 'default'}] Using its own queue "${ownQueueFile}" ` +
            `(${baseQueue.length} cells) instead of the shared ${QUEUE_FILENAME}.`
        );
      }

      const deviceQueue = skipFlashlight
        ? baseQueue.filter((e) => e.execution.className !== "FlashlightTest")
        : baseQueue;

      for (let i = 0; i < deviceQueue.length; i++) {
        const exp = deviceQueue[i];

        // Resume support: a cell whose final run already exists is complete, so skip it.
        // Without this, any restart re-runs the queue from index 0 and overwrites good data,
        // which is what previously made mid-run fixes impossible to apply.
        const doneDir = await adb.buildOutputDir(device, exp.env.appName, exp.output.fileName);
        const lastRun = exp.execution.runRange.end;
        // Complete means: the final run exists AND no run in the cell is marked failed.
        // Checking only the last run let a cell with an interior failure (e.g. run 6 bad,
        // run 15 good) look finished, leaving it permanently short of usable runs.
        const anyFailedMarker =
          fs.existsSync(doneDir) &&
          fs.readdirSync(doneDir).some((f) => /^FAILED-/.test(f));
        const alreadyDone =
          fs.existsSync(`${doneDir}/batterystats-${lastRun}.txt`) && !anyFailedMarker;
        if (alreadyDone) {
          completedCount++;
          console.log(
            `[Device: ${device || 'default'}] SKIP (already collected) ${exp.output.fileName}`
          );
          continue;
        }

        console.log(`\n=======================================================`);
        console.log(`[Device: ${device || 'default'}] EXPERIMENT RUNNING...`);
        console.log(`Function: ${exp.meta.functionName}`);
        console.log(`File:     ${exp.output.fileName}`);
        console.log(`=======================================================`);

        let batteryLevel = await adb.getBatteryLevel(device);
        // An emulator's battery never actually drains, and the `unplug` override below
        // pins it wherever it was, so this loop would never exit on an AVD.
        const isEmulator = (device || "").startsWith("emulator-");

        // iOS has no on-demand battery query (see getBatteryLevel's comment) and no Meross
        // plug to physically re-enable charging - `batteryLevel` only ever updates when a
        // test finishes and its on-device CSV gets parsed, which cannot happen while paused.
        // The generic "wait here polling every 60s until 95%" loop below would therefore
        // spin forever, forever logging the same frozen number. So on iOS, stop the queue
        // outright at the threshold instead. Note this does not checkpoint progress: the
        // queue file has no notion of "already completed", so re-running the CLI later
        // (once the device is charged) re-executes the whole queue from the start rather
        // than resuming - wasted time, but not unsafe, since each rerun's output simply
        // overwrites the same run-numbered files with fresh data.
        if (!isEmulator && isIOS && batteryLevel < 25) {
          console.log(
            `[Device: ${device || 'default'}] Battery is at ${batteryLevel}%. Stopping experiments here ` +
            `(no automated charge control on iOS) - charge the device and re-run the CLI to continue.`
          );
          return;
        }

        if (!isEmulator && batteryLevel < 25) {
          console.log(`[Device: ${device || 'default'}] Battery is at ${batteryLevel}%. Pausing experiments to charge...`);
          if (useMeross) {
            await meross.turnPlugOn(device);
          } else {
            // Clear the fake "unplugged" state, otherwise the device never reports
            // charging and the wait loop below spins forever.
            await adb.enableCharging(device);
            console.log(`[Device: ${device || 'default'}] ⚠️ PLEASE MANUALLY PLUG IN THE DEVICE TO CHARGE ⚠️`);
          }

          // Charging slows sharply once the cell enters constant-voltage: measured on the
          // Pixel 10 Pro, 25->95% takes ~74 min and the last 10 points alone are 26% of it
          // (~1.6 min/point below 70%, ~2.7 min/point above 80%). Stopping at 85% cuts about
          // a quarter off every pause. Measurement is unaffected - the plug is cut either
          // way, this only sets where each discharge cycle starts.
          while (batteryLevel < CHARGE_CEILING_PERCENT) {
            await new Promise(resolve => setTimeout(resolve, 60000));
            batteryLevel = await adb.getBatteryLevel(device);
            console.log(`[Device: ${device || 'default'}] Charging... current level: ${batteryLevel}%`);
          }
          console.log(`[Device: ${device || 'default'}] Battery reached ${batteryLevel}%. Resuming experiments.`);
          
          if (!useMeross) {
            console.log(`[Device: ${device || 'default'}] ⚠️ PLEASE MANUALLY UNPLUG THE DEVICE NOW ⚠️`);
            console.log(`[Device: ${device || 'default'}] Waiting 10 seconds before resuming...`);
            await new Promise(resolve => setTimeout(resolve, 10000));
          }
        }

        if (useMeross) {
          await meross.turnPlugOff(device);
        } else {
          // No smart plug: tell the platform the device is on battery so batterystats
          // actually records a discharge session (a no-op on iOS).
          await adb.disableCharging(device);
        }

        // Cutting mains power reaches the battery service ~15-25s later. Parameters applied
        // before that land while the OS still thinks it is charging, and battery saver
        // refuses to engage in that state - so wait for the device to actually be on battery.
        let onBattery = await adb.waitUntilDischarging(device);
        if (!onBattery && useMeross) {
          // The OFF command can report success without the plug switching (seen on
          // 2026-09-15 right after a reboot). Send it once more before giving up.
          console.error(`[Device: ${device || 'default'}] Still on mains - re-sending plug OFF...`);
          await meross.turnPlugOff(device);
          onBattery = await adb.waitUntilDischarging(device);
        }
        if (!onBattery) {
          // Never measure a charging device. Previously the wait only warned and the cell ran
          // anyway, which recorded 11 runs on mains. Skipping to the next cell cannot help -
          // the charger problem applies to every cell - so stop the campaign with power
          // restored and let a human (or the watchdog, later) decide when to retry.
          console.error(
            `CAMPAIGN STOPPED: ${device || 'default'} still reports charging after cutting the ` +
              `plug twice. No data was recorded for ${exp.output.fileName}.`
          );
          if (useMeross) {
            try { await meross.turnPlugOn(device); } catch (e) { console.error("plug ON failed:", e.message || e); }
          }
          process.exit(2);
        }

        // A FAILED-setup.txt from an earlier campaign outlives the failure it recorded.
        // Left in place it makes a re-collected cell look permanently invalid, and the
        // resume check below treats it as incomplete - so the cell is re-run on every
        // restart, forever. Clear it as soon as setup succeeds for this cell.
        const clearStaleSetupMarker = async () => {
          const dir = await adb.buildOutputDir(device, exp.env.appName, exp.output.fileName);
          const marker = `${dir}/FAILED-setup.txt`;
          if (fs.existsSync(marker)) fs.unlinkSync(marker);
        };

        // 1. Setup General Parameters
        // ---------------------------
        // Retried before giving up: the most common cause of a setup failure is a transient
        // device state (a dozing screen, a setting that has not settled), which a second
        // attempt clears.
        let generalMsg = await adb.startUITest(
          device,
          "Util",
          "setupGeneralParameters",
          exp.env.packageName,
          exp.env.suffix,
          exp.params.generalArgsString
        );

        if (generalMsg === "error") {
          console.error(
            `⚠️  [Device: ${device || 'default'}] setupGeneralParameters failed - retrying once...`
          );
          await new Promise((r) => setTimeout(r, 5000));
          generalMsg = await adb.startUITest(
            device,
            "Util",
            "setupGeneralParameters",
            exp.env.packageName,
            exp.env.suffix,
            exp.params.generalArgsString
          );
        }

        // A queue of a thousand experiments must not be destroyed by one bad cell. Skip this
        // experiment, record why, and carry on - the summary at the end lists every skip.
        if (generalMsg === "error") {
          const outputDir = await adb.buildOutputDir(device, exp.env.appName, exp.output.fileName);
          fs.writeFileSync(
            `${outputDir}/FAILED-setup.txt`,
            `setupGeneralParameters failed twice for ${exp.output.fileName}.\n` +
              `Parameters were not applied, so no run in this cell is valid.\n`
          );
          failedRuns.push({
            device: device || "default",
            fileName: exp.output.fileName,
            run: "setup",
            reasons: ["setupGeneralParameters failed twice - experiment skipped"],
          });
          console.error(
            `❌ [Device: ${device || 'default'}] SKIPPING ${exp.output.fileName} - parameters could not be applied`
          );
          continue;
        }

        await clearStaleSetupMarker();


        // 2. Setup Specific Methods (if defined)
        // --------------------------------------
        if (exp.setup && exp.setup.specific.length > 0) {
          for (const setupStep of exp.setup.specific) {
            console.log(`[Device: ${device || 'default'}] > Running setup method: ${setupStep.className}#${setupStep.method}`);
            await adb.startUITest(
              device,
              setupStep.className,
              setupStep.method,
              exp.env.packageName,
              exp.env.suffix
            );
          }
        }

        // 3. Main Execution Loop
        // ----------------------
        console.log(`[Device: ${device || 'default'}] > Executing ${exp.execution.functionName} (Runs ${exp.execution.runRange.start} to ${exp.execution.runRange.end})`);

        // Every run number must end up holding one VALID measurement. A failed attempt is
        // retried into the same slot instead of consuming it, so a cell configured for 15
        // runs yields 15 usable runs rather than 15 minus however many happened to fail.
        const MAX_ATTEMPTS = 3;

        for (let run = exp.execution.runRange.start; run <= exp.execution.runRange.end; run++) {
          let attempt = 0;
          let runOk = false;
          let lastReasons = [];

          while (attempt < MAX_ATTEMPTS && !runOk) {
            attempt++;
            process.stdout.write(
              `[Device: ${device || 'default'}] Run ${run}${attempt > 1 ? ` (attempt ${attempt}/${MAX_ATTEMPTS})` : ''}... 
`
            );

          // Resolve output directory once so all measurement sources write to the same place
          const outputDir = await adb.buildOutputDir(device, exp.env.appName, exp.output.fileName);

          // Start measurement sources before the test
          const batteryPoller = await adb.startBatteryPolling(device);
          let powerTraceHandle = null;
          if (powerTraceSupported) {
            powerTraceHandle = await adb.startPowerTrace(device, exp.execution.className);
          }

          // Run the specific test function
          const testResult = await adb.startUITest(
            device,
            exp.execution.className,
            exp.execution.functionName,
            exp.env.packageName,
            exp.env.suffix,
            exp.params.specificArgsString
          );

          // Stop measurement sources after the test
          if (powerTraceSupported) {
            await adb.stopAndPullPowerTrace(device, powerTraceHandle, outputDir, run);
          }
          await batteryPoller.stop(outputDir, run);

          // Save battery stats
          const statsOk = await adb.outputBatteryStatsTo(
            device,
            exp.env.appName,
            exp.output.fileName,
            run,
            exp.env.measurePackage || exp.env.packageName
          );

          // Pull the second, independent BatteryManager-based reading (written by the
          // app under test itself, i.e. exp.env.packageName without the test suffix).
          await adb.pullBatteryManagerApiReadings(
            device,
            exp.env.appName,
            exp.output.fileName,
            run,
            exp.env.packageName
          );

          // A failed test still produces output files, so mark the run on disk. Continuing
          // is deliberate - one flaky run should not abandon a long queue - but the marker
          // keeps the bad data from being mistaken for a good measurement downstream.
            const reasons = [];
            if (testResult === "error") reasons.push("test execution failed");
            if (statsOk === false) reasons.push("incomplete measurement data");
            runOk = reasons.length === 0;
            lastReasons = reasons;

            // Grab the device-side evidence before anything else touches the phone. The
            // capture files are overwritten by the next failure and deleted once pulled,
            // so this is the only window in which they exist.
            if (!runOk) {
              await adb.pullFailureCapture(
                device,
                exp.env.appName,
                exp.output.fileName,
                run,
                attempt,
                exp.env.packageName
              );

              // Then put the app back to a known state, because a failed run leaves it
              // wherever it broke and nothing else resets it.
              //
              // Each test force-stops its own app when it finishes, but that line sits at
              // the END of the test, so a run that throws never reaches it. On 2026-11-21 a
              // stray long-press left Signal's conversation context menu ("Archive, Delete,
              // Mute, Pin...") on screen; the menu is a modal, so the window dump contains
              // no chat list at all and every selector for it fails. Signal was never
              // restarted, so run 2 met the same menu, and so did all the rest: 150 invalid
              // runs - ten whole cells - from one bad tap.
              //
              // This runs between runs, never inside a measured window, and only after a
              // failure, so a passing run is byte-identical to the ones already collected.
              // A failure now costs one run instead of a cell.
              await adb.forceStopApp(device, APP_UNDER_TEST[exp.execution.className]);
            }

            // Clean battery stats before the next attempt, or before the next run.
            await adb.cleanBatteryStatus(device);

            if (runOk) {
              // An earlier attempt may have left a marker for this slot; it is good now.
              const stale = `${outputDir}/FAILED-${run}.txt`;
              if (fs.existsSync(stale)) fs.unlinkSync(stale);
              console.log(`[Device: ${device || 'default'}] Run ${run} Done.`);
            } else if (attempt < MAX_ATTEMPTS) {
              console.error(
                `[Device: ${device || 'default'}] Run ${run} failed (${reasons.join("; ")}) - retrying...`
              );
              await new Promise((r) => setTimeout(r, 5000));
            }
          }

          // Out of attempts: mark the slot so it can never be mistaken for a measurement.
          if (!runOk) {
            const failDir = await adb.buildOutputDir(device, exp.env.appName, exp.output.fileName);
            failedRuns.push({
              device: device || "default",
              fileName: exp.output.fileName,
              run,
              reasons: lastReasons.concat([`failed ${MAX_ATTEMPTS} attempts`]),
            });
            fs.writeFileSync(
              `${failDir}/FAILED-${run}.txt`,
              `Run ${run} of ${exp.execution.className}#${exp.execution.functionName} is NOT valid data.
` +
                `Reason: ${lastReasons.join("; ")} (failed ${MAX_ATTEMPTS} attempts)
`
            );
            console.error(
              `[Device: ${device || 'default'}] Run ${run} INVALID after ${MAX_ATTEMPTS} attempts (${lastReasons.join("; ")})`
            );
          }
        }

        // 4. Reset Default Values
        // -----------------------
        console.log(`[Device: ${device || 'default'}] > Resetting default values`);
        await adb.startUITest(
          device,
          "Util",
          "resetDefaultValues",
          exp.env.packageName,
          exp.env.suffix,
          exp.params.generalArgsString
        );

        completedCount++;
        console.log(`[Device: ${device || 'default'}] Completed ${completedCount}/${deviceQueue.length}`);
      }
    }

    // A single unhandled throw used to end a multi-day campaign - a dropped adb link on
    // any unguarded exec was enough. Because the resume check skips cells that are already
    // collected, restarting a crashed worker costs only the cell that was in flight, so it
    // is far better to retry than to exit.
    async function resilientWorker(device) {
      const MAX_RESTARTS = 50;
      for (let attempt = 0; ; attempt++) {
        try {
          await worker(device);
          return;
        } catch (err) {
          if (attempt >= MAX_RESTARTS) {
            console.error(
              `[Device: ${device || 'default'}] Worker failed ${MAX_RESTARTS} times - giving up.`
            );
            throw err;
          }
          console.error(
            `[Device: ${device || 'default'}] Worker crashed: ${err.message}. ` +
              `Restarting in 60s (resume skips what is already collected).`
          );
          await new Promise((r) => setTimeout(r, 60000));
        }
      }
    }

    await Promise.all(devices.map(device => resilientWorker(device)));

    if (useMeross) {
      for (const device of devices) await meross.turnPlugOn(device);
    } else {
      for (const device of devices) await adb.enableCharging(device);
    }

    if (failedRuns.length === 0) {
      console.log("\n✅ All experiments in the queue have been executed successfully.");
      process.exit(0);
    }

    console.error(`\n⚠️  Queue finished, but ${failedRuns.length} run(s) produced INVALID data:`);
    for (const f of failedRuns) {
      console.error(`   - [${f.device}] ${f.fileName} run ${f.run}: ${f.reasons.join("; ")}`);
    }
    console.error("Each is marked with a FAILED-<run>.txt next to its output. Exclude them from analysis.");
    process.exit(1);

  } catch (error) {
    console.error("An error occurred during execution:", error);
    process.exit(1);
  }
}

// Which general_parameters keys iOS has a real implementation for, and - for keys where
// only a subset of values is safe to apply - which option keys are allowed. `null` means
// every value config.json defines for that key is fine. See SetGeneralParametersUITest.swift
// for the airplane-mode-must-stay-off rationale.
const IOS_GENERAL_PARAM_ALLOWED_VALUES = {
  brightness: null,
  theme: null,
  saving: null,
  airplane: ["off"],
};

/**
 * Reads config.json and returns an array of experiment objects
 */
function generateExperimentsQueue(isIOS = false) {
  const configFilePath = path.join(__dirname, "configUI/config.json");
  const configFileContent = fs.readFileSync(configFilePath, "utf8");
  const rawConfig = JSON.parse(configFileContent);

  // Validate config using Joi
  const schema = Joi.object({
    config: Joi.object({
      app_name: Joi.string().required(),
      package_name: Joi.string().required(),
      suffix: Joi.string().required(),
      exec_start: Joi.number().integer().min(1).required(),
      exec_end: Joi.number().integer().min(1).required()
    }).required(),
    general_parameters: Joi.object().pattern(
      Joi.string(),
      Joi.object().pattern(
        Joi.string(),
        Joi.object({ command: Joi.string().required() })
      )
    ).optional(),
    tests: Joi.array().items(
      Joi.object({
        class_name: Joi.string().required(),
        short_form: Joi.string().required(),
        measure_package: Joi.string().optional(),
        skip_general: Joi.array().items(Joi.object({ command: Joi.string().required() })).optional(),
        functions: Joi.array().items(
          Joi.object({
            name: Joi.string().required(),
            parameters: Joi.object().pattern(
              Joi.string(),
              Joi.object().pattern(
                Joi.string(),
                Joi.object({ command: Joi.string().required() })
              )
            ).optional()
          })
        ).required(),
        setup_methods: Joi.object().optional()
      }).unknown(true)
    ).required()
  }).unknown(true);

  const { error, value: parsedConfig } = schema.validate(rawConfig, { abortEarly: false });
  
  if (error) {
    console.error("❌ ERROR: config.json validation failed!");
    error.details.forEach(detail => console.error(` - ${detail.message}`));
    process.exit(1);
  }

  const { config, general_parameters, tests } = parsedConfig;

  const queue = [];

  for (const test of tests) {
    const { class_name, short_form, skip_general, functions, setup_methods, measure_package } = test;

    // Handle skip_general logic. Brightness/theme/saving are fully wired up on the iOS side
    // (see SetGeneralParametersUITest.swift) and vary freely. Airplane mode is wired up too,
    // but restricted to "off" only - toggling it "on" during a real (unplugged, wireless
    // XCUITest) campaign run would kill the Wi-Fi connection the test runner itself depends
    // on, stranding the device with no way for a later invocation to reach it and turn it
    // back off. It's still applied and verified every run (not skipped), just never varied.
    // Refresh rate has no iOS implementation at all: this device (iPad Air M4) has a fixed
    // 60Hz display, not ProMotion, so there is no user-facing setting to control regardless.
    // Including an unimplemented axis in iOS's combinatorics would produce real experiment
    // folders mislabeled with a condition (e.g. "refresh-fps_120") that was never applied.
    // skip_general itself applies to both platforms uniformly: a test that declares it (e.g.
    // FlashlightTest skipping all five) gets that respected on iOS too, not just Android.
    const generalParams = isIOS
      ? Object.fromEntries(
          Object.entries(general_parameters)
            .filter(([key]) => IOS_GENERAL_PARAM_ALLOWED_VALUES.hasOwnProperty(key))
            .map(([key, options]) => {
              const allowedValues = IOS_GENERAL_PARAM_ALLOWED_VALUES[key];
              if (!allowedValues) return [key, options];
              return [
                key,
                Object.fromEntries(Object.entries(options).filter(([optionKey]) => allowedValues.includes(optionKey))),
              ];
            })
        )
      : { ...general_parameters };
    if (skip_general) {
      skip_general.forEach((skipParam) => {
        delete generalParams[skipParam.command];
      });
    }

    for (const func of functions) {
      const { name: functionName, parameters: specificParameters } = func;

      const parameterCombinations = combineParameters(
        generalParams,
        specificParameters
      );

      // Sort to ensure consistent naming order
      const sortedParameterCombinations = parameterCombinations.sort((a, b) => {
        const fileNameA = buildFileName(short_form, functionName, a);
        const fileNameB = buildFileName(short_form, functionName, b);
        return fileNameA.localeCompare(fileNameB);
      });

      for (const combination of sortedParameterCombinations) {
        const fileName = buildFileName(short_form, functionName, combination);

        // Prepare General Arguments String
        const generalArgs = combination
          .filter((param) => isGeneralParam(param.type, general_parameters))
          .reduce((acc, param) => {
            acc[param.type] = param.command;
            return acc;
          }, {});

        const generalArgsString = Object.entries(generalArgs)
          .map(([key, value]) => `-e ${key} ${value}`)
          .join(" ");

        // Identify Specific Setup Methods
        const requiredSetupMethods = [];
        if (setup_methods) {
          for (const [setupKey, setupValues] of Object.entries(setup_methods)) {
            for (const [paramKey, paramValue] of Object.entries(
              specificParameters[setupKey] || {}
            )) {
              if (combination.some((param) => param.command === paramValue.command)) {
                const setupMethod = setupValues[paramKey]?.command;
                if (setupMethod) {
                  requiredSetupMethods.push({
                    className: class_name,
                    method: setupMethod,
                  });
                }
              }
            }
          }
        }

        // Prepare Specific Arguments String
        const specificArgs = combination
          .filter((param) => !isGeneralParam(param.type, general_parameters))
          .reduce((acc, param) => {
            acc[param.type] = param.command;
            return acc;
          }, {});

        const specificArgsString = Object.entries(specificArgs)
          .map(([key, value]) => `-e ${key} ${value}`)
          .join(" ");

        // Build the experiment object
        queue.push({
          meta: {
            shortForm: short_form,
            functionName: functionName,
          },
          env: {
            packageName: config.package_name,
            appName: config.app_name,
            suffix: config.suffix,
            // Process to profile with `dumpsys meminfo`. Defaults to the instrumentation
            // process, which is the one still alive when the dump is taken (the app's own
            // process is already gone). Set `measure_package` on a test to point at a
            // third-party app instead, e.g. com.google.android.youtube for YouTubeTest.
            measurePackage: measure_package || `${config.package_name}.${config.suffix}`,
          },
          execution: {
            className: class_name,
            // Kept verbatim: the JUnit runner matches method names case-sensitively, and a
            // lowercased name silently matches nothing ("OK (0 tests)") instead of failing.
            functionName: functionName,
            runRange: { start: config.exec_start, end: config.exec_end },
          },
          params: {
            generalArgsString: generalArgsString,
            specificArgsString: specificArgsString,
          },
          setup: {
            specific: requiredSetupMethods,
          },
          output: {
            fileName: fileName,
          },
        });
      }
    }
  }

  return queue;
}

// ---------------------------------------------------------
// HELPER FUNCTIONS
// ---------------------------------------------------------

function isGeneralParam(type, generalParameters) {
  return Object.keys(generalParameters).includes(type);
}

function buildFileName(shortForm, functionName, params) {
  return `${shortForm}_${functionName}_${params
    .map(({ type, command }) => `${type}-${command}`)
    .join("_")}`;
}

function combineParameters(generalParams, specificParams) {
  const generalCombinations = cartesian(
    Object.entries(generalParams).map(([type, options]) =>
      Object.values(options).map((o) => ({ type, command: o.command }))
    )
  );

  const specificCombinations = cartesian(
    Object.entries(specificParams || {}).map(([type, options]) =>
      Object.values(options).map((o) => ({ type, command: o.command }))
    )
  );

  return generalCombinations.flatMap((g) =>
    specificCombinations.map((s) => [...s, ...g])
  );
}

function cartesian(arrays) {
  return arrays.reduce(
    (acc, array) =>
      acc.flatMap((accItem) => array.map((item) => [...accItem, item])),
    [[]]
  );
}

module.exports = {
  run,
};