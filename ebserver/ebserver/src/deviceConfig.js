// Reads devices.json: which Meross plug and which queue belong to each phone.
//
// Both answers used to be implicit - one plug, one queue, one phone. Running two phones at
// once makes each of them a real choice, and the cost of choosing wrong is asymmetric: a
// mis-bound plug produces a complete, plausible-looking set of measurements taken while the
// device was on mains. So everything here either resolves exactly or throws.

const fs = require("fs");
const path = require("path");

const CONFIG_FILE = path.join(__dirname, "..", "devices.json");

let cache = null;

function load() {
  if (cache) return cache;
  if (!fs.existsSync(CONFIG_FILE)) {
    cache = {};
    return cache;
  }
  const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
  cache = {};
  for (const [key, value] of Object.entries(raw)) {
    if (key.startsWith("_")) continue; // "_comment" and friends
    cache[key] = value;
  }
  return cache;
}

/** The entry for an adb device id, or null when the device is not configured. */
function entryFor(device) {
  if (!device) return null;
  return load()[device] || null;
}

/** Meross plug name wired to this device, or null to fall back to the single-plug path. */
function plugNameFor(device) {
  const e = entryFor(device);
  return e && e.plug ? e.plug : null;
}

/** Queue file this device should work through, or null to use the shared queue. */
function queueFileFor(device) {
  const e = entryFor(device);
  return e && e.queue ? e.queue : null;
}

/** Human-readable name for logs; falls back to the adb id. */
function labelFor(device) {
  const e = entryFor(device);
  return (e && e.label) || device || "default";
}

/** True when devices.json names a plug for at least one device. */
function hasPlugMapping() {
  return Object.values(load()).some((e) => e && e.plug);
}

/**
 * Whether this device should be measured at all. Default: yes.
 *
 * Parking a phone used to mean keeping it out of adb, which does not hold. ebserver calls
 * bootstrapWifiConnections() before it lists devices, and that takes EVERY usb device,
 * runs `adb tcpip 5555`, reads its wlan0 address and `adb connect`s it - so a phone plugged
 * in only to install an apk is promoted to a wifi device and joins the campaign at the next
 * start. The watchdog restarts ebserver within 15 minutes of it dying, so "I unplugged it
 * before anything restarted" is not something you get to decide.
 *
 * `"active": false` is checked after the bootstrap, against the id the bootstrap produced,
 * so the phone can be attached by cable and still be ignored.
 */
function isActive(device) {
  const e = entryFor(device);
  if (!e) return true; // unconfigured devices keep the old behaviour
  return e.active !== false;
}

/**
 * Removes parked devices from a list of connected adb ids, logging each one.
 *
 * Silence here would be the dangerous part: a phone missing from the campaign for a reason
 * nobody can see reads exactly like a phone that failed to connect.
 */
function filterActive(devices) {
  const kept = [];
  for (const d of devices) {
    if (isActive(d)) {
      kept.push(d);
    } else {
      console.log(
        `[Device: ${d}] SKIPPED - ${labelFor(d)} is marked "active": false in ` +
          `${CONFIG_FILE}. It is attached but will not be measured. Set "active": true ` +
          `(or remove the field) and restart to put it back in the campaign.`
      );
    }
  }
  return kept;
}

module.exports = {
  CONFIG_FILE,
  entryFor,
  plugNameFor,
  queueFileFor,
  labelFor,
  hasPlugMapping,
  isActive,
  filterActive,
};
