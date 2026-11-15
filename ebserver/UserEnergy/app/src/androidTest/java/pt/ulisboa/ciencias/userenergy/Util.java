package pt.ulisboa.ciencias.userenergy;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.LargeTest;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;

import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.IOException;

import pt.ulisboa.ciencias.userenergy.enums.AirplaneMode;
import pt.ulisboa.ciencias.userenergy.enums.BatterySaving;
import pt.ulisboa.ciencias.userenergy.enums.Bright;
import pt.ulisboa.ciencias.userenergy.enums.Refresh;
import pt.ulisboa.ciencias.userenergy.enums.Theme;

/**
 * Utility class for automated UI tests and system settings modifications.
 * Includes methods for adjusting refresh rates, enabling/disabling airplane mode,
 * toggling battery-saving mode, and adjusting screen brightness dynamically.
 */
@RunWith(AndroidJUnit4.class)
@LargeTest
public class Util {

    /** Time for a settings write to propagate through the relevant system service. */
    private static final long SETTLE_MS = 1500;

    /**
     * Wakes and unlocks the screen, then waits for the display to actually be on.
     *
     * <p>Brightness and refresh-rate changes are no-ops against a dozing display, so this
     * must happen before any parameter is applied and before any measurement starts.
     */
    public static void wakeScreen() throws Exception {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        if (!device.isScreenOn()) {
            device.wakeUp();
            Thread.sleep(1000);
        }
        // Dismiss the keyguard if one is present; a locked screen also blocks UI automation.
        device.executeShellCommand("wm dismiss-keyguard");
        Thread.sleep(500);

        for (int i = 0; i < 10 && !device.isScreenOn(); i++) {
            device.wakeUp();
            Thread.sleep(500);
        }
        if (!device.isScreenOn()) {
            throw new AssertionError("Screen would not turn on - cannot apply display settings.");
        }
    }

    /**
     * Test: Set refresh rate to 30 FPS.
     */
    @Test
    public void refresh_FPS30() throws Exception {
        setRefreshRate(Refresh.FPS30);
    }

    /**
     * Test: Set refresh rate to 60 FPS.
     */
    @Test
    public void refresh_FPS60() throws Exception {
        setRefreshRate(Refresh.FPS60);
    }

    /**
     * Test: Set refresh rate to 120 FPS.
     */
    @Test
    public void refresh_FPS120() throws Exception {
        setRefreshRate(Refresh.FPS120);
    }

    /**
     * Dynamically sets the screen refresh rate.
     *
     * @param refreshRate The desired refresh rate (e.g., 30.0, 60.0, 120.0).
     * @throws InterruptedException if the thread is interrupted while sleeping.
     * @throws IOException if there is an error executing the shell command.
     */
    public static void setRefreshRate(Refresh refreshRate) throws InterruptedException, IOException {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        device.executeShellCommand("settings put system peak_refresh_rate " + refreshRate.value);
        device.executeShellCommand("settings put system min_refresh_rate " + refreshRate.value);
        Thread.sleep(SETTLE_MS);

        for (String key : new String[] {"peak_refresh_rate", "min_refresh_rate"}) {
            String got = device.executeShellCommand("settings get system " + key).trim();
            if (!approximately(got, refreshRate.value)) {
                throw new AssertionError(
                        "Refresh rate did not apply: wanted " + key + "=" + refreshRate.value
                                + " but read '" + got + "'.");
            }
        }
    }

    /** Compares a settings readback against the requested rate, tolerating 60 vs 60.0. */
    private static boolean approximately(String got, double want) {
        try {
            return Math.abs(Double.parseDouble(got) - want) < 0.5;
        } catch (NumberFormatException e) {
            return false;
        }
    }

    /**
     * Test: Enable airplane mode and Wi-Fi.
     */
    @Test
    public void airplane_AirOn() throws Exception {
        setAirplaneMode(AirplaneMode.ON);
    }

    /**
     * Test: Disable airplane mode and enable Wi-Fi.
     */
    @Test
    public void airplane_AirOff() throws Exception {
        setAirplaneMode(AirplaneMode.OFF);
    }

    /**
     * Toggles airplane mode and Wi-Fi settings.
     *
     * @param airplane True to enable airplane mode and Wi-Fi; false to disable airplane mode and enable Wi-Fi.
     * @throws InterruptedException if the thread is interrupted while sleeping.
     * @throws IOException if there is an error executing the shell command.
     */
    public static void setAirplaneMode(AirplaneMode airplane) throws InterruptedException, IOException {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        String want = airplane == AirplaneMode.ON ? "1" : "0";
        String state = airplane == AirplaneMode.ON ? "true" : "false";
        device.executeShellCommand("settings put global airplane_mode_on " + want);
        device.executeShellCommand(
                "am broadcast -a android.intent.action.AIRPLANE_MODE --ez state " + state);
        // Wi-Fi is re-enabled in both branches so adb-over-Wi-Fi survives the toggle.
        device.executeShellCommand("svc wifi enable");
        Thread.sleep(SETTLE_MS);

        String got = device.executeShellCommand("settings get global airplane_mode_on").trim();
        if (!want.equals(got)) {
            throw new AssertionError(
                    "Airplane mode did not apply: wanted " + want + " but read '" + got + "'.");
        }
    }

    /**
     * Test: Enable battery-saving mode.
     */
    @Test
    public void batterySaving_SavOn() throws Exception {
        setBatterySaving(BatterySaving.ON);
    }

    /**
     * Test: Disable battery-saving mode.
     */
    @Test
    public void batterySaving_SavOff() throws Exception {
        setBatterySaving(BatterySaving.OFF);
    }

    /**
     * Toggles the battery-saving mode.
     *
     * @param saving True to enable battery-saving mode; false to disable it.
     * @throws InterruptedException if the thread is interrupted while sleeping.
     * @throws IOException if there is an error executing the shell command.
     */
    public static void setBatterySaving(BatterySaving saving) throws InterruptedException, IOException {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        String want = saving == BatterySaving.ON ? "1" : "0";
        device.executeShellCommand("settings put global low_power " + want);
        Thread.sleep(SETTLE_MS);

        // Android silently refuses to enter battery saver while the device is charging, so
        // the write above can succeed and change nothing. Without this check the experiment
        // records "saving-on" data taken with battery saver off.
        String got = device.executeShellCommand("settings get global low_power").trim();
        if (!want.equals(got)) {
            throw new AssertionError(
                    "Battery saver did not apply: wanted low_power=" + want + " but read '" + got + "'.");
        }
        if (saving == BatterySaving.ON && isCharging(device)) {
            throw new AssertionError(
                    "Battery saver cannot engage while the device is charging. Unplug it (or let "
                            + "ebserver cut the Meross plug / run `dumpsys battery unplug`) before this test.");
        }
    }

    /** True when the platform still reports an attached power source. */
    private static boolean isCharging(UiDevice device) throws IOException {
        String dump = device.executeShellCommand("dumpsys battery");
        return dump.contains("AC powered: true")
                || dump.contains("USB powered: true")
                || dump.contains("Wireless powered: true");
    }

    /**
     * Test: Enable dark mode.
     */
    @Test
    public void setTheme_dark() throws Exception {
        setTheme(Theme.DARK);
    }

    /**
     * Test: Enable light mode.
     */
    @Test
    public void setTheme_light() throws Exception {
        setTheme(Theme.LIGHT);
    }

    public static void setTheme(Theme theme) throws InterruptedException, IOException {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        String want = theme == Theme.DARK ? "yes" : "no";
        device.executeShellCommand("cmd uimode night " + want);
        Thread.sleep(SETTLE_MS);

        // `cmd uimode night` echoes the resulting mode, e.g. "Night mode: no".
        String got = device.executeShellCommand("cmd uimode night").trim();
        if (!got.toLowerCase().endsWith(want)) {
            throw new AssertionError(
                    "Theme did not apply: wanted night=" + want + " but read '" + got + "'.");
        }
    }




    /**
     * Test: Set screen brightness to full.
     */
    @Test
    public void brightness_FullB() throws IOException, InterruptedException {
        setBrightness(Bright.FULL);
    }

    /**
     * Test: Set screen brightness to two-thirds (~67%).
     */
    @Test
    public void brightness_TwoThirds() throws IOException, InterruptedException {
        setBrightness(Bright.TWOTHIRDS);
    }

    /**
     * Test: Set screen brightness to 50% (half).
     */
    @Test
    public void brightness_HalfB() throws IOException, InterruptedException {
        setBrightness(Bright.HALF);
    }

    /**
     * Test: Set screen brightness to 25% (quarter).
     */
    @Test
    public void brightness_QuartB() throws IOException, InterruptedException {
        setBrightness(Bright.QUART);
    }

    /**
     * Test: Set screen brightness to minimum (0%).
     */
    @Test
    public void brightness_ZeroB() throws IOException, InterruptedException {
        setBrightness(Bright.ZERO);
    }

    /**
     * Sets the screen brightness level.
     *
     * @param brightness The desired brightness level (0-255).
     * @throws IOException if there is an error executing the shell command.
     * @throws InterruptedException if the thread is interrupted while sleeping.
     */
    public static void setBrightness(Bright brightness) throws IOException, InterruptedException {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

        // The platform clamps the minimum to 1, but the clamp is applied asynchronously by
        // the display service: an immediate read of a written 0 returns 0, and only a few
        // seconds later does it become 1. Requiring exactly 1 therefore failed whenever the
        // value settled at 0, which is what skipped every brightness-zero cell in the
        // 2026-08 campaign (408 of 1224). Accept either for ZERO.
        int wanted = Math.max(brightness.value, 1);
        final int floor = brightness.value == 0 ? 0 : wanted;
        int actual = -1;

        // Just after the screen wakes, the display service restores its own brightness and
        // briefly overrides the value written here - a single write then reads back as the
        // previous level. Re-applying until it holds is reliable; failing on the first read
        // is not.
        for (int attempt = 0; attempt < 6; attempt++) {
            // Adaptive brightness continuously rewrites screen_brightness from the ambient
            // light sensor, so auto mode must be off or the manual value is overwritten.
            device.executeShellCommand("settings put system screen_brightness_mode 0");
            device.executeShellCommand("settings put system screen_brightness " + brightness.value);
            Thread.sleep(SETTLE_MS);

            String got = device.executeShellCommand("settings get system screen_brightness").trim();
            try {
                actual = Integer.parseInt(got);
            } catch (NumberFormatException e) {
                throw new AssertionError("Could not read back screen_brightness, got '" + got + "'.");
            }
            if (actual == wanted || actual == floor) {
                return;
            }
        }

        {
            throw new AssertionError(
                    "Brightness did not apply: wanted " + (floor == wanted ? String.valueOf(wanted) : floor + " or " + wanted)
                            + " but the device settled at " + actual
                            + ". " + thermalHint(device)
                            + " Energy measurements taken now would not reflect brightness-"
                            + brightness.name().toLowerCase() + ".");
        }
    }

    /**
     * Display brightness is capped while the device is thermally throttled, which silently
     * lowers high brightness values. Surfaced in the failure message so a capped run is not
     * mistaken for a broken command.
     */
    private static String thermalHint(UiDevice device) {
        try {
            String dump = device.executeShellCommand("dumpsys thermalservice");
            java.util.regex.Matcher m =
                    java.util.regex.Pattern.compile("Thermal Status:\\s*(\\d+)").matcher(dump);
            if (m.find() && Integer.parseInt(m.group(1)) > 0) {
                return "Device is thermally throttled (Thermal Status: " + m.group(1)
                        + "), which caps display brightness - let it cool before measuring.";
            }
        } catch (Exception ignored) {
            // Diagnostic only; never mask the original assertion.
        }
        return "";
    }

    /**
     * General parameter setup test.
     * This test configures the environment based on the provided parameters.
     *
     */
    @Test
    public void setupGeneralParameters() {
        try {
            // The device dozes in the gap between experiments, and the display service will
            // not apply a brightness change while the screen is off - it keeps reporting the
            // previous value, which made the verification below fail on a correct command.
            // Every measurement must start from an awake screen anyway.
            wakeScreen();

            int count = 0;
            // Parse parameters from adb arguments
            String theme = InstrumentationRegistry.getArguments().getString("theme");
            String bLevel = InstrumentationRegistry.getArguments().getString("brightness");
            String plane = InstrumentationRegistry.getArguments().getString("airplane");
            String saving = InstrumentationRegistry.getArguments().getString("saving");
            String refresh = InstrumentationRegistry.getArguments().getString("refresh");

            if (bLevel != null) {
                Bright brightEnum = Bright.valueOf(bLevel.toUpperCase());
                // Call the method to configure brightness
                Util.setBrightness(brightEnum);
                count++;
            }

            if (theme != null) {
                Theme themeEnum = Theme.valueOf(theme.toUpperCase());
                // Call the method to configure the refresh rate
                Util.setTheme(themeEnum);
                count++;
            }

            if (refresh != null) {
                Refresh refreshEnum = Refresh.valueOf(refresh.toUpperCase());
                // Call the method to configure the refresh rate
                Util.setRefreshRate(refreshEnum);
                count++;
            }

            if (plane != null) {
                AirplaneMode airplaneEnum = AirplaneMode.valueOf(plane.toUpperCase());
                // Call the method to configure airplane mode
                Util.setAirplaneMode(airplaneEnum);
                count++;
            }

            if (saving != null) {
                BatterySaving savingEnum = BatterySaving.valueOf(saving.toUpperCase());
                // Call the method to configure battery saving mode
                Util.setBatterySaving(savingEnum);
                count++;
            }

            Thread.sleep(600*count);


        } catch (Exception e) {
            e.printStackTrace();
            throw new AssertionError("Test failed due to exception: " + e.getMessage(), e);
        }
    }

    @Test
    public void resetDefaultValues() {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());
        String[][] entries = {
            {"secure", "ui_night_mode"},
            {"system", "min_refresh_rate"},
            {"system", "peak_refresh_rate"},
            {"system", "screen_brightness"},
            // setBrightness turns adaptive brightness off; without restoring it the phone is
            // left on manual brightness long after the experiment ends.
            {"system", "screen_brightness_mode"},
            {"global", "airplane_mode_on"},
            {"global", "low_power"},
            // Set by the platform when battery saver is enabled; if left behind, battery
            // saver silently re-engages on the next discharge and taints later runs.
            {"global", "low_power_sticky"}
        };
        StringBuilder failures = new StringBuilder();
        try {
            for (String[] entry : entries) {
                String result = device.executeShellCommand(
                        "settings delete " + entry[0] + " " + entry[1]).trim();
                if (result.toLowerCase().contains("error")) {
                    failures.append(entry[1]).append(": ").append(result).append("\n");
                }
            }
        } catch (IOException e) {
            throw new RuntimeException(e);
        }
        if (failures.length() > 0) {
            throw new AssertionError("Some settings failed to reset:\n" + failures);
        }
    }
}
