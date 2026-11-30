package pt.ulisboa.ciencias.gameinjector;

import android.app.Instrumentation;
import android.app.UiAutomation;
import android.os.Bundle;
import android.util.Log;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;

import org.junit.Test;
import org.junit.runner.RunWith;

/**
 * Entry points of the injector, started from the host with
 * <pre>adb shell am instrument -w -e class pt.ulisboa.ciencias.gameinjector.GameInjectorTest#play_window -e package ... \
 *     pt.ulisboa.ciencias.gameinjector/androidx.test.runner.AndroidJUnitRunner</pre>
 * All settings are instrumentation arguments (see {@link #config()}); no tap crosses ADB while a method runs.
 *
 * Common arguments: package (required), activity (.MainActivity), x and y (required, START / flap / dismiss tap).
 * Tap list: offsets_ms (comma separated, ms from START, the first is 0) or offsets_file (a file on the phone that holds
 * the same list, read with the shell uid, e.g. /data/local/tmp/offsets.txt).
 */
@RunWith(AndroidJUnit4.class)
public class GameInjectorTest {

    private static final String TAG = GamePlayer.TAG;

    /**
     * Plays for window_ms: replays the list, restarts after a death and goes on until the window is over.
     * Arguments: window_ms (30000), check_ms (2500), start_wait_ms (500; the relaunch START wait), restart (tap | relaunch,
     * default tap), dismiss_ms (700), tap_wait_ms (500), pipe_shift_ms (0), gap_ms (300), post_check_ms (250),
     * restart_deadline_ms (10000), retap_ms (1500), pipe_check (1 | 0) and the state thresholds listed in {@link #config()}.
     */
    @Test
    public void play_window() throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        GamePlayer player = new GamePlayer(inst.getUiAutomation(), UiDevice.getInstance(inst), config());
        player.playWindow(offsets(UiDevice.getInstance(inst)));
    }

    /** Replays the list on absolute deadlines from one second after the start; no checks and no restart. */
    @Test
    public void replay_taps() throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        GamePlayer player = new GamePlayer(inst.getUiAutomation(), UiDevice.getInstance(inst), config());
        player.replayTaps(offsets(UiDevice.getInstance(inst)));
    }

    /** Logs the injector version (GamePlayer.VERSION) and does nothing else. */
    @Test
    public void version() {
        Log.i(TAG, "injector version=" + GamePlayer.VERSION);
    }

    /**
     * Tap-restart probe: how soon after the start screen is back can START be tapped. Taps START, lets the bird die (no
     * more taps), polls screenshots until the start screen shows, waits w ms after that and taps START again; repeats for
     * every w in waits_ms, cycles times each. The host reads the bird height before each START flap from the video.
     * Logs "restart_probe" lines. Arguments: waits_ms (300,700,1200,2000), cycles (2), dismiss_ms (300).
     */
    @Test
    public void tap_restart_probe() throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        GamePlayer.Config cfg = config();
        GamePlayer player = new GamePlayer(inst.getUiAutomation(), UiDevice.getInstance(inst), cfg);
        String[] waits = arg("waits_ms", "300,700,1200,2000").split(",");
        int cycles = Integer.parseInt(arg("cycles", "2"));
        long dismissNs = Long.parseLong(arg("dismiss_ms", "300")) * 1_000_000L;

        long t = System.nanoTime() + 500_000_000L;
        player.sleepUntil(t);
        player.injectTap(cfg.x, cfg.y);
        long tapT = System.nanoTime();
        Log.i(TAG, "restart_probe tap cycle=-1 w=0 first");
        int cycle = 0;
        for (String ws : waits) {
            long w = Long.parseLong(ws.trim());
            for (int c = 0; c < cycles; c++) {
                // 1. wait for the game-over screen (it stays until it is tapped)
                long over = -1;
                long deadline = System.nanoTime() + 8_000_000_000L;
                while (System.nanoTime() < deadline) {
                    long c0 = System.nanoTime();
                    int wc = player.titleWhite();
                    long c1 = System.nanoTime();
                    if (c0 - tapT > 500_000_000L && wc > cfg.overMin && wc < cfg.startMin) {
                        over = (c0 + c1) / 2;
                        break;
                    }
                }
                if (over < 0) {
                    Log.i(TAG, "restart_probe FAIL cycle=" + cycle + " no game-over screen within 8 s");
                    return;
                }
                // 2. one tap dismisses it
                player.sleepUntil(over + dismissNs);
                long dismissT = System.nanoTime();
                player.injectTap(cfg.x, cfg.y);
                // 3. wait for the start screen
                long seen = -1;
                int polls = 0;
                deadline = System.nanoTime() + 8_000_000_000L;
                int taps = 1;
                long lastTap = dismissT;
                while (System.nanoTime() < deadline) {
                    long c0 = System.nanoTime();
                    int wc = player.titleWhite();
                    long c1 = System.nanoTime();
                    polls++;
                    if (c0 - dismissT > 100_000_000L && wc > cfg.startMin) {
                        seen = (c0 + c1) / 2;
                        break;
                    }
                    if (c1 - lastTap > cfg.retapNs) {          // the tap was ignored (too soon after game over): tap again
                        player.injectTap(cfg.x, cfg.y);
                        lastTap = System.nanoTime();
                        taps++;
                    }
                }
                if (seen < 0) {
                    Log.i(TAG, "restart_probe FAIL cycle=" + cycle + " no start screen within 8 s after the dismiss tap");
                    return;
                }
                // 4. wait w ms after the start screen showed, then START
                long target = seen + w * 1_000_000L;
                player.sleepUntil(target);
                tapT = System.nanoTime();
                player.injectTap(cfg.x, cfg.y);
                Log.i(TAG, "restart_probe tap cycle=" + cycle + " w=" + w + " over_to_dismiss_ms=" + (dismissT - over) / 1_000_000L
                        + " dismiss_to_start_screen_ms=" + (seen - dismissT) / 1_000_000L + " dismiss_taps=" + taps + " polls=" + polls
                        + " late_us=" + (tapT - target) / 1000);
                cycle++;
            }
        }
    }

    /**
     * Start-height probe after a relaunch: force-stop, start, then START either w ms after the start screen was seen
     * (w positive) or a fixed -w ms after "am start" (w negative); the bird is left to fly 1.2 s and the game is stopped
     * again. The host reads the bird height before each START flap from the video.
     * Arguments: waits_ms (-2500,300,800,1500), cycles (5).
     */
    @Test
    public void relaunch_probe() throws Exception {
        Instrumentation inst = InstrumentationRegistry.getInstrumentation();
        UiDevice device = UiDevice.getInstance(inst);
        GamePlayer.Config cfg = config();
        GamePlayer player = new GamePlayer(inst.getUiAutomation(), device, cfg);
        String[] waits = arg("waits_ms", "-2500,300,800,1500").split(",");
        int cycles = Integer.parseInt(arg("cycles", "5"));
        int cycle = 0;
        for (int c = 0; c < cycles; c++) {
            for (String ws : waits) {
                long w = Long.parseLong(ws.trim());
                device.executeShellCommand("am force-stop " + cfg.pkg);
                Thread.sleep(600);
                device.executeShellCommand("am start -n " + cfg.pkg + "/" + cfg.activity);
                long launched = System.nanoTime();
                long target;
                long seenAfter = -1;
                if (w < 0) {
                    target = launched - w * 1_000_000L;
                } else {
                    long seen = player.waitStartScreen(8_000_000_000L);
                    if (seen < 0) {
                        Log.i(TAG, "relaunch_probe FAIL cycle=" + cycle + " no start screen within 8 s");
                        return;
                    }
                    seenAfter = (seen - launched) / 1_000_000L;
                    target = seen + w * 1_000_000L;
                }
                player.sleepUntil(target);
                long tapT = System.nanoTime();
                player.injectTap(cfg.x, cfg.y);
                Log.i(TAG, "relaunch_probe tap cycle=" + cycle + " w=" + w + " start_screen_seen_after_launch_ms=" + seenAfter
                        + " tap_after_launch_ms=" + (tapT - launched) / 1_000_000L);
                Thread.sleep(1200);
                cycle++;
            }
        }
        device.executeShellCommand("am force-stop " + cfg.pkg);
    }

    /** Settings from the instrumentation arguments; every game-specific value is an argument. */
    private static GamePlayer.Config config() {
        GamePlayer.Config c = new GamePlayer.Config();
        c.pkg = required("package");
        c.activity = arg("activity", c.activity);
        c.x = Integer.parseInt(required("x"));
        c.y = Integer.parseInt(required("y"));
        c.windowNs = ms("window_ms", c.windowNs);
        c.checkNs = ms("check_ms", c.checkNs);
        c.postCheckNs = ms("post_check_ms", c.postCheckNs);
        c.gapNs = ms("gap_ms", c.gapNs);
        c.startWaitNs = ms("start_wait_ms", c.startWaitNs);
        c.tapRestart = !arg("restart", "tap").equals("relaunch");
        c.dismissNs = ms("dismiss_ms", c.dismissNs);
        c.tapWaitNs = ms("tap_wait_ms", c.tapWaitNs);
        c.restartDeadlineNs = ms("restart_deadline_ms", c.restartDeadlineNs);
        c.retapNs = ms("retap_ms", c.retapNs);
        c.pipeShiftS = Double.parseDouble(arg("pipe_shift_ms", "0")) / 1000.0;

        c.titleX0 = integer("title_x0", c.titleX0);
        c.titleX1 = integer("title_x1", c.titleX1);
        c.titleY0 = integer("title_y0", c.titleY0);
        c.titleY1 = integer("title_y1", c.titleY1);
        c.titleStride = integer("title_stride", c.titleStride);
        c.white = integer("white", c.white);
        c.overMin = integer("over_min", c.overMin);
        c.startMin = integer("start_min", c.startMin);

        c.panelX = integer("panel_x", c.panelX);
        c.panelY = integer("panel_y", c.panelY);
        int[] rgb = triple("panel_rgb", c.panelR, c.panelG, c.panelB);
        c.panelR = rgb[0];
        c.panelG = rgb[1];
        c.panelB = rgb[2];
        int[] tol = triple("panel_tol", c.panelTolR, c.panelTolG, c.panelTolB);
        c.panelTolR = tol[0];
        c.panelTolG = tol[1];
        c.panelTolB = tol[2];

        c.pipeCheck = !arg("pipe_check", "1").equals("0");
        c.pipeFirstS = Double.parseDouble(arg("pipe_first_s", String.valueOf(c.pipeFirstS)));
        c.pipeSpacingS = Double.parseDouble(arg("pipe_spacing_s", String.valueOf(c.pipeSpacingS)));
        c.pipeSpeed = Double.parseDouble(arg("pipe_speed", String.valueOf(c.pipeSpeed)));
        c.birdX = integer("bird_x", c.birdX);
        c.pipeY = integer("pipe_y", c.pipeY);
        c.pipeDx = integer("pipe_dx", c.pipeDx);
        c.pipeCount = integer("pipe_count", c.pipeCount);
        c.pipeXMin = integer("pipe_x_min", c.pipeXMin);
        c.pipeXMax = integer("pipe_x_max", c.pipeXMax);
        c.greenRG = integer("green_rg", c.greenRG);
        c.greenGB = integer("green_gb", c.greenGB);
        return c;
    }

    /** The tap list in ns from START: offsets_ms inline, or offsets_file read on the phone as the shell user. */
    private static long[] offsets(UiDevice device) throws Exception {
        String text = arg("offsets_ms", null);
        String file = arg("offsets_file", null);
        if (file != null) {
            text = device.executeShellCommand("cat " + file);
        }
        if (text == null || text.trim().isEmpty()) {
            throw new IllegalArgumentException("offsets_ms or offsets_file is required");
        }
        String[] parts = text.trim().split("[,\\s]+");
        long[] offs = new long[parts.length];
        for (int i = 0; i < parts.length; i++) {
            offs[i] = (long) (Double.parseDouble(parts[i]) * 1_000_000.0);
        }
        return offs;
    }

    private static long ms(String key, long fallbackNs) {
        return (long) (Double.parseDouble(arg(key, String.valueOf(fallbackNs / 1_000_000L))) * 1_000_000.0);
    }

    private static int integer(String key, int fallback) {
        return Integer.parseInt(arg(key, String.valueOf(fallback)));
    }

    private static int[] triple(String key, int a, int b, int c) {
        String v = arg(key, null);
        if (v == null) {
            return new int[] {a, b, c};
        }
        String[] p = v.split(",");
        return new int[] {Integer.parseInt(p[0].trim()), Integer.parseInt(p[1].trim()), Integer.parseInt(p[2].trim())};
    }

    private static String required(String key) {
        String v = arg(key, null);
        if (v == null) {
            throw new IllegalArgumentException("missing instrumentation argument: " + key);
        }
        return v;
    }

    private static String arg(String key, String fallback) {
        Bundle args = InstrumentationRegistry.getArguments();
        String value = args.getString(key);
        return value != null ? value : fallback;
    }
}
