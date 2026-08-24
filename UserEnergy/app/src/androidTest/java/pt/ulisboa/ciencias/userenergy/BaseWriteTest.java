package pt.ulisboa.ciencias.userenergy;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.BatteryManager;
import android.provider.Settings;
import android.view.KeyEvent;

import androidx.test.espresso.intent.Intents;
import androidx.test.platform.app.InstrumentationRegistry;

import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject;
import androidx.test.uiautomator.UiObjectNotFoundException;
import androidx.test.uiautomator.UiSelector;

import org.junit.After;
import org.junit.Before;

import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

public abstract class BaseWriteTest {

    // Second, independent energy data source alongside the existing host-side ADB
    // polling (adbCommands.js's startBatteryPolling reads current_now/voltage_now via
    // shell over ADB) so the two can be cross-checked against each other later.
    // Sampled in-process via the BatteryManager API on a background thread with a 1s
    // cadence, buffered in memory only. Nothing touches disk until tearDown(), which
    // runs after the timed @Test method has already finished, so this instrumentation
    // adds no I/O (and minimal CPU) during the actual measurement window.
    private Thread batteryManagerPollerThread;
    private volatile boolean batteryManagerPollingActive;
    private final List<String> batteryManagerSamples = new ArrayList<>();

    @Before
    public void setUp() throws InterruptedException, UiObjectNotFoundException {
        Intents.init();
        startBatteryManagerPolling();

        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) {
            if (!Settings.System.canWrite(InstrumentationRegistry.getInstrumentation().getTargetContext())) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS);
                intent.setData(Uri.parse("package:" + InstrumentationRegistry.getInstrumentation().getTargetContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                InstrumentationRegistry.getInstrumentation().getTargetContext().startActivity(intent);

                UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

                Thread.sleep(2000);

                UiObject toggleSwitch = device.findObject(new UiSelector().className("android.widget.Switch"));
                if (toggleSwitch.exists() && !toggleSwitch.isChecked()) {
                    toggleSwitch.click();
                }

                Thread.sleep(500);
            }
        }
    }

    @After
    public void tearDown() throws InterruptedException {
        stopBatteryManagerPollingAndWrite();

        Intents.release();
        try {
            UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()).pressHome();
        } catch (Exception e) {
            e.printStackTrace();
        }
        Thread.sleep(100);
    }

    private void startBatteryManagerPolling() {
        batteryManagerSamples.clear();
        batteryManagerPollingActive = true;
        batteryManagerPollerThread = new Thread(() -> {
            BatteryManager batteryManager = (BatteryManager) InstrumentationRegistry.getInstrumentation()
                    .getTargetContext().getSystemService(Context.BATTERY_SERVICE);
            while (batteryManagerPollingActive) {
                long timestampMs = System.currentTimeMillis();
                int capacity = batteryManager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                long currentNowUa = batteryManager.getLongProperty(BatteryManager.BATTERY_PROPERTY_CURRENT_NOW);
                long chargeCounterUah = batteryManager.getLongProperty(BatteryManager.BATTERY_PROPERTY_CHARGE_COUNTER);
                long energyCounterNwh = batteryManager.getLongProperty(BatteryManager.BATTERY_PROPERTY_ENERGY_COUNTER);
                batteryManagerSamples.add(timestampMs + "," + capacity + "," + currentNowUa + "," + chargeCounterUah + "," + energyCounterNwh);
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException e) {
                    break;
                }
            }
        }, "BatteryManagerPoller");
        batteryManagerPollerThread.start();
    }

    // energy_counter_nwh may read Long.MIN_VALUE on devices that don't support that
    // property — left as-is (not filtered out) so that's visible in the data itself
    // rather than silently dropped.
    private void stopBatteryManagerPollingAndWrite() {
        batteryManagerPollingActive = false;
        if (batteryManagerPollerThread != null) {
            batteryManagerPollerThread.interrupt();
            try {
                batteryManagerPollerThread.join(2000);
            } catch (InterruptedException ignored) { }
        }
        if (batteryManagerSamples.isEmpty()) return;

        try {
            File outputFile = new File(
                    InstrumentationRegistry.getInstrumentation().getTargetContext().getExternalFilesDir(null),
                    "battery_manager_readings.csv");
            try (FileWriter writer = new FileWriter(outputFile, false)) {
                writer.write("timestamp_ms,capacity_percent,current_now_ua,charge_counter_uah,energy_counter_nwh\n");
                for (String line : batteryManagerSamples) {
                    writer.write(line);
                    writer.write("\n");
                }
            }
        } catch (IOException e) {
            e.printStackTrace();
        }
    }

    protected static TextMessage parseMessageArg() {
        String messageSize = InstrumentationRegistry.getArguments().getString("message");
        if (messageSize == null) {
            throw new AssertionError("Required test argument 'message' was not provided. Pass --e message SHORT|MEDIUM|LONG|ACK");
        }
        return TextMessage.valueOf(messageSize.toUpperCase());
    }

    protected static void typeMessage(UiDevice device, UiObject messageField, TextMessage msg)
            throws UiObjectNotFoundException, InterruptedException {
        messageField.click();
        for (char c : msg.value.toCharArray()) {
            int keyCode = KeyEvent.keyCodeFromString("KEYCODE_" + Character.toUpperCase(c));
            if (Character.isSpaceChar(c)) {
                keyCode = KeyEvent.KEYCODE_SPACE;
            } else if (c == '.') {
                keyCode = KeyEvent.KEYCODE_PERIOD;
            } else if (c == ',') {
                keyCode = KeyEvent.KEYCODE_COMMA;
            }
            if (keyCode != KeyEvent.KEYCODE_UNKNOWN) {
                device.pressKeyCode(keyCode);
                Thread.sleep(50);
            }
        }
    }
}
