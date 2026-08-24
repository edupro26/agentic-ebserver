const Meross = require('meross-iot');
require('dotenv').config();

const options = {
  email: process.env.MEROSS_EMAIL,
  password: process.env.MEROSS_PASSWORD
};

let merossInstance = null;
let plugDevice = null;
let connectionPromise = null;

async function initMeross() {
  if (plugDevice) return plugDevice;
  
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
        
        // Wait a brief moment for devices to populate
        await new Promise(r => setTimeout(r, 2000));
        
        const devices = merossInstance.devices.list();
        for (const device of devices) {
          if (device.name && device.name.toLowerCase() === 'smart plug') {
            plugDevice = device;
            break;
          }
        }
        
        if (!plugDevice && devices.length > 0) {
          // Fallback to the first device if "smart plug" isn't found exactly
          console.log(`Could not find a device strictly named 'smart plug'. Defaulting to first device: ${devices[0].name}`);
          plugDevice = devices[0];
        }

        if (!plugDevice) {
          throw new Error(
            "No Meross devices found on the account - cannot control charging."
          );
        }
        console.log(`Successfully bound to Meross device: ${plugDevice.name}`);
        return plugDevice;
      } catch (err) {
        // Reset so a later call can retry instead of reusing a rejected promise.
        connectionPromise = null;
        throw err;
      }
    })();
  }
  return connectionPromise;
}

async function setPlug(on) {
  const device = await initMeross();
  if (!device || !device.toggle) {
    throw new Error(
      `Meross device ${device ? device.name : "(none)"} does not support toggle commands.`
    );
  }
  console.log(`Turning ${on ? "ON" : "OFF"} ${device.name}...`);
  await device.toggle.set({ channel: 0, on });
  console.log(`Meross Plug turned ${on ? "ON" : "OFF"}.`);
}

// Failures propagate on purpose. turnPlugOff() not taking effect means the device stays on
// mains for the whole experiment, so the run must stop rather than record charging data.
async function turnPlugOn() {
  await setPlug(true);
}

async function turnPlugOff() {
  await setPlug(false);
}

module.exports = {
  turnPlugOn,
  turnPlugOff
};
