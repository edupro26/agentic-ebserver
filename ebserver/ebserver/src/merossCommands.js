const Meross = require('meross-iot');
const deviceConfig = require('./deviceConfig');
require('dotenv').config();

const options = {
  email: process.env.MEROSS_EMAIL,
  password: process.env.MEROSS_PASSWORD
};

let merossInstance = null;
let connectionPromise = null;
// Resolved plug handles, keyed by lower-cased Meross device name. One cloud session serves
// every plug on the account, so only the per-plug handles need to be kept apart.
const plugsByName = new Map();

function resetSession() {
  plugsByName.clear();
  connectionPromise = null;
  merossInstance = null;
}

/**
 * Keeps an EventEmitter's 'error' event from terminating the process.
 *
 * Charging control is a support function - losing the Meross session must degrade into a
 * retry on the next call, never end a multi-day measurement campaign.
 */
function attachErrorHandler(emitter, label) {
  if (!emitter || typeof emitter.on !== "function") return;
  emitter.on("error", (err) => {
    console.error(
      `Meross ${label} error (recovering): ${(err && err.message) || err}`
    );
    resetSession();
  });
}

async function connect() {
  if (!options.email || !options.password) {
    // Thrown rather than logged: a null plug silently degrades into "measure while the
    // device is charging", which produces a full set of plausible-looking but invalid runs.
    throw new Error(
      "Meross credentials are missing. Create ebserver/.env with MEROSS_EMAIL and " +
        "MEROSS_PASSWORD, or run with --no-meross to manage charging over adb instead."
    );
  }

  if (!connectionPromise) {
    connectionPromise = (async () => {
      try {
        console.log("Connecting to Meross Cloud...");
        merossInstance = await Meross.connect(options);

        // The library is an EventEmitter and emits 'error' when its cloud keepalive lapses.
        // An 'error' event with no listener is rethrown by Node outside any promise chain,
        // so it bypasses every try/catch here and in UIModule and kills the process - that
        // is exactly how a 22h outage happened on 2026-09-11 ("Keepalive timeout").
        // Listening makes the drop recoverable: clear the cached handles so the next
        // turnPlugOn/Off reconnects instead of using a dead session.
        attachErrorHandler(merossInstance, "cloud");

        // Wait a brief moment for devices to populate
        await new Promise(r => setTimeout(r, 2000));
        return merossInstance;
      } catch (err) {
        // Reset so a later call can retry instead of reusing a rejected promise.
        connectionPromise = null;
        throw err;
      }
    })();
  }
  return connectionPromise;
}

/** Every switchable plug on the account. */
async function listPlugs() {
  const instance = await connect();
  return instance.devices.list().filter((d) => d && d.toggle);
}

/** Plug names as the Meross account spells them - for diagnostics and error messages. */
async function listPlugNames() {
  return (await listPlugs()).map((d) => d.name);
}

/**
 * Resolves the plug wired to one phone.
 *
 * The old code took the first device named 'smart plug' and, failing that, devices[0].
 * That silent fallback is only harmless while the account holds a single plug. With one
 * plug per phone it becomes the worst kind of bug: picking the wrong one cuts mains to the
 * phone that is mid-measurement and leaves the other recording on mains, and both outcomes
 * look like perfectly normal data afterwards. So an ambiguous account with an unmapped
 * device is a hard error, naming what is on the account and what to put in devices.json.
 */
async function plugFor(device) {
  const wanted = deviceConfig.plugNameFor(device);
  const plugs = await listPlugs();

  if (plugs.length === 0) {
    throw new Error("No switchable Meross devices found on the account - cannot control charging.");
  }

  let chosen = null;
  if (wanted) {
    chosen = plugs.find((d) => d.name && d.name.toLowerCase() === wanted.toLowerCase()) || null;
    if (!chosen) {
      throw new Error(
        `devices.json maps ${deviceConfig.labelFor(device)} (${device}) to a Meross plug named ` +
          `"${wanted}", which is not on the account. Plugs found: ` +
          `${plugs.map((d) => `"${d.name}"`).join(", ")}. Fix the "plug" value in ` +
          `${deviceConfig.CONFIG_FILE}.`
      );
    }
  } else if (plugs.length === 1) {
    // Single-plug bench: the historical behaviour, and unambiguous.
    chosen = plugs[0];
  } else {
    throw new Error(
      `${plugs.length} Meross plugs are on the account but ${deviceConfig.labelFor(device)} ` +
        `(${device}) has no "plug" entry in ${deviceConfig.CONFIG_FILE}. Refusing to guess: ` +
        `switching the wrong plug would measure one phone on mains and drain the other. ` +
        `Plugs found: ${plugs.map((d) => `"${d.name}"`).join(", ")}.`
    );
  }

  const key = chosen.name.toLowerCase();
  if (!plugsByName.has(key)) {
    attachErrorHandler(chosen, `device ${chosen.name}`);
    console.log(
      `Bound Meross plug "${chosen.name}" to ${deviceConfig.labelFor(device)}` +
        (device ? ` (${device})` : "")
    );
    plugsByName.set(key, chosen);
  }
  return plugsByName.get(key);
}

async function setPlug(on, device) {
  const plug = await plugFor(device);
  if (!plug.toggle) {
    throw new Error(`Meross device ${plug.name} does not support toggle commands.`);
  }
  console.log(`Turning ${on ? "ON" : "OFF"} ${plug.name} (${deviceConfig.labelFor(device)})...`);
  await plug.toggle.set({ channel: 0, on });
  console.log(`Meross plug ${plug.name} turned ${on ? "ON" : "OFF"}.`);
}

// Failures propagate on purpose. turnPlugOff() not taking effect means the device stays on
// mains for the whole experiment, so the run must stop rather than record charging data.
async function turnPlugOn(device = "") {
  await setPlug(true, device);
}

async function turnPlugOff(device = "") {
  await setPlug(false, device);
}

module.exports = {
  turnPlugOn,
  turnPlugOff,
  listPlugNames,
};
