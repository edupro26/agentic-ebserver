package pt.ulisboa.ciencias.userenergy;

import android.content.Context;
import android.content.Intent;
import android.graphics.Rect;
import android.net.Uri;
import android.os.BatteryManager;
import android.provider.Settings;
import android.view.KeyEvent;

import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

import androidx.test.espresso.intent.Intents;
import androidx.test.platform.app.InstrumentationRegistry;

import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject;
import androidx.test.uiautomator.UiObjectNotFoundException;
import androidx.test.uiautomator.UiScrollable;
import androidx.test.uiautomator.UiSelector;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;

public abstract class BaseWriteTest {

    /**
     * Saves a screenshot, the window hierarchy and the foreground package whenever a test
     * fails, so a one-line UiObjectNotFoundException can be told apart from a consent
     * dialog, a logged-out session or an app that simply had not finished loading.
     *
     * <p>Inherited by every subclass, and it owns the post-test {@code pressHome()} - see
     * {@link FailureCapture} for why teardown cannot do that itself.
     */
    @Rule
    public final FailureCapture failureCapture = new FailureCapture();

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

        grantWriteSettings();
    }

    /**
     * Grants WRITE_SETTINGS through appops rather than by driving the Settings UI.
     *
     * <p>The previous approach opened ACTION_MANAGE_WRITE_SETTINGS and looked for an
     * {@code android.widget.Switch}. Android 16's Settings renders that toggle with a
     * different widget class, so the switch was never found, the permission was never
     * granted, and every messaging test silently left the Settings page sitting in the back
     * stack underneath the app being measured. appops is granted to the instrumentation
     * shell, so it works headlessly and is stable across OS versions.
     */
    private static void grantWriteSettings() throws InterruptedException {
        if (android.os.Build.VERSION.SDK_INT < android.os.Build.VERSION_CODES.M) {
            return;
        }
        String pkg = InstrumentationRegistry.getInstrumentation().getTargetContext().getPackageName();
        if (Settings.System.canWrite(
                InstrumentationRegistry.getInstrumentation().getTargetContext())) {
            return;
        }
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        try {
            device.executeShellCommand("appops set " + pkg + " WRITE_SETTINGS allow");
        } catch (IOException e) {
            throw new AssertionError("Could not grant WRITE_SETTINGS to " + pkg, e);
        }
        Thread.sleep(500);
    }

    @After
    public void tearDown() throws InterruptedException {
        stopBatteryManagerPollingAndWrite();

        Intents.release();
        // pressHome() and the 100 ms settle that used to follow it deliberately do NOT
        // happen here any more; FailureCapture does both, after it has recorded the screen.
        // (@After runs before any rule can see the failure, so going home at this point
        // replaced the failing screen with the launcher and every capture was useless.)
        //
        // Nothing is added or removed overall: teardown still runs
        // Intents.release() -> pressHome() -> sleep(100), in that order, on the passing
        // path. That matters because teardown sits inside the measured energy window - a
        // stray extra sleep here would make every cell measured from now on slightly more
        // expensive than the 1,070 already collected, for no reason at all.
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

    /**
     * Sentinel for {@code -e chat} meaning "just open whatever conversation is on top".
     */
    public static final String CHAT_FIRST = "FIRST";

    /**
     * Resolves the optional {@code -e chat} argument naming the conversation to open.
     *
     * <p>Defaults to the top conversation, which is the long-standing behaviour. Pass
     * {@code -e chat "<name>"} to target a specific conversation instead - useful when the
     * top of the list is not the intended recipient.
     */
    protected static String parseChatArg() {
        String chat = InstrumentationRegistry.getArguments().getString("chat");
        return (chat == null || chat.trim().isEmpty()) ? CHAT_FIRST : chat.trim();
    }

    /**
     * Opens the conversation named by {@code -e chat}, scrolling the list to find it.
     *
     * @return true when a named chat was opened; false when the caller should fall back to
     *     its own positional selection (only when {@code -e chat FIRST} was given).
     */
    protected static boolean openNamedChat(UiDevice device, String chat)
            throws UiObjectNotFoundException {
        if (CHAT_FIRST.equalsIgnoreCase(chat)) {
            return false;
        }

        // Rows expose their title as TextView text in some clients and only as the row's
        // content-description in others (Telegram sets both; its cells are custom-drawn).
        if (clickIfPresent(device, new UiSelector().textContains(chat))
                || clickIfPresent(device, new UiSelector().descriptionContains(chat))) {
            return true;
        }

        UiScrollable list = new UiScrollable(new UiSelector().scrollable(true).instance(0));
        if (list.waitForExists(3000)) {
            list.setMaxSearchSwipes(20);
            try {
                // scrollTextIntoView only searches forward, so a chat above the current
                // scroll position is never found unless the list is rewound first.
                list.scrollToBeginning(20);
            } catch (UiObjectNotFoundException ignored) {
                // Not scrollable after all; the direct lookups below still apply.
            }
            if (clickIfPresent(device, new UiSelector().textContains(chat))
                    || clickIfPresent(device, new UiSelector().descriptionContains(chat))) {
                return true;
            }
            try {
                if (list.scrollTextIntoView(chat)
                        && clickIfPresent(device, new UiSelector().textContains(chat))) {
                    return true;
                }
            } catch (UiObjectNotFoundException ignored) {
                // Fall through to the error below.
            }
        }

        throw new UiObjectNotFoundException(
                "Could not find a conversation matching \"" + chat + "\". Check the name, or pass "
                        + "-e chat " + CHAT_FIRST + " to use the top conversation.");
    }

    /**
     * Clicks the send button and verifies the message actually left the compose box.
     *
     * <p>Every messenger test used to wrap the click in {@code if (sendButton.exists())}, so
     * when the selector missed, the message was typed and never sent - and the test still
     * reported success. The energy run then measured composing without sending.
     */
    protected static void sendAndVerify(UiDevice device, UiObject messageField, TextMessage msg)
            throws UiObjectNotFoundException, InterruptedException {
        // typeMessage injects key events without shift, so the composed text is lower case
        // regardless of how the enum spells it - every comparison here must ignore case.
        String head = msg.value.substring(0, Math.min(12, msg.value.length())).toLowerCase();

        // 1. Confirm the text actually landed in the box. If the field never took focus the
        // key events go nowhere, leaving an empty box that looks exactly like a sent message.
        String composed = messageField.exists() ? messageField.getText() : null;
        if (composed == null || !composed.toLowerCase().contains(head)) {
            throw new AssertionError(
                    "Message was never typed into the compose box (found \"" + composed + "\"). "
                            + "The field likely did not take focus, so nothing could be sent.");
        }

        // 2. Send. Match the send control narrowly: a bare ".*send.*" also matches controls
        // like "Send a voice message", which does something else entirely.
        UiObject sendButton = device.findObject(
                new UiSelector().descriptionMatches("(?i)^\\s*send\\s*(message)?\\s*$"));
        if (!sendButton.exists()) {
            sendButton = device.findObject(
                    new UiSelector().resourceIdMatches("(?i).*(send|btn_send).*").clickable(true));
        }
        if (!sendButton.exists()) {
            sendButton = device.findObject(new UiSelector().descriptionContains("Send"));
        }
        if (!sendButton.exists()) {
            throw new UiObjectNotFoundException(
                    "Send button not found - the message was typed but never sent.");
        }
        clickClearOf(device, sendButton, messageField);
        Thread.sleep(2000);

        // 3. Confirm delivery by finding the text in the conversation, not by inferring it
        // from an empty compose box.
        boolean inConversation =
                device.findObject(new UiSelector().textContains(head)).exists()
                        || device.findObject(new UiSelector().descriptionContains(head)).exists();
        String remaining = messageField.exists() ? messageField.getText() : null;
        boolean stillComposing =
                remaining != null && remaining.toLowerCase().contains(head);

        if (stillComposing || !inConversation) {
            throw new AssertionError(
                    "Message does not appear to have been sent. Compose box now: \"" + remaining
                            + "\"; message text found in conversation: " + inConversation);
        }
    }

    /**
     * Clicks {@code target}, avoiding any area it shares with {@code overlapping}.
     *
     * <p>Telegram's send control is an {@code android.view.View} whose bounds overlap the
     * compose EditText. {@link UiObject#click()} taps the node's centre, which falls inside
     * the text field, so the tap focused the input instead of sending and the message sat in
     * the box while the test reported success.
     */
    private static void clickClearOf(UiDevice device, UiObject target, UiObject overlapping)
            throws UiObjectNotFoundException {
        Rect t = target.getBounds();
        Rect o = overlapping.exists() ? overlapping.getBounds() : null;

        int x = t.centerX();
        if (o != null && Rect.intersects(t, o) && o.right < t.right) {
            // Aim between the overlap's right edge and the target's right edge.
            x = o.right + Math.max((t.right - o.right) / 2, 1);
        }
        if (!device.click(Math.min(x, t.right - 1), t.centerY())) {
            target.click();
        }
    }

    /** Clicks the first node matching {@code selector}, if one is on screen. */
    private static boolean clickIfPresent(UiDevice device, UiSelector selector) {
        UiObject candidate = device.findObject(selector);
        if (!candidate.exists()) {
            return false;
        }
        try {
            candidate.click();
            return true;
        } catch (UiObjectNotFoundException e) {
            return false;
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
