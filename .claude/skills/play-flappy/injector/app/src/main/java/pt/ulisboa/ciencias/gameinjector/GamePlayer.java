package pt.ulisboa.ciencias.gameinjector;

import android.app.UiAutomation;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.os.SystemClock;
import android.util.Log;
import android.view.InputDevice;
import android.view.MotionEvent;
import androidx.test.uiautomator.UiDevice;

import java.util.concurrent.locks.LockSupport;

/**
 * Plays a game from a timed tap list and keeps it running for a fixed window: replays the list, notices a death with a
 * sparse screenshot check, restarts by tapping in the game and starts the list again until the window is over.
 *
 * Self-contained on purpose: it knows nothing about a particular game or about the package it lives in, so the same file
 * is copied into the ebserver test (only the package line changes). Everything game-specific is in {@link Config}.
 * Logs one line per event under {@link #TAG}; the scripts of the skill parse those lines, do not change their format.
 */
final class GamePlayer {

    static final String TAG = "TapProbe";

    /** Keep equal to versionName in app/build.gradle; the skill's scripts reinstall the APK when they differ. */
    static final String VERSION = "1";

    /** Everything that differs between games, devices and refresh rates. */
    static final class Config {
        String pkg;
        String activity = ".MainActivity";
        int x;                                  // START / flap / dismiss tap
        int y;

        long windowNs = 30_000_000_000L;
        long checkNs = 2_500_000_000L;          // sparse state check while the list is running
        long postCheckNs = 250_000_000L;        // state check period after the list is used up
        long gapNs = 300_000_000L;              // a check needs this much room before the next tap
        long startWaitNs = 500_000_000L;        // relaunch: START this long after "am start"
        boolean tapRestart = true;              // restart by tapping in the game (relaunch is the fallback)
        long dismissNs = 700_000_000L;          // tap the game-over screen once it has shown this long
        long tapWaitNs = 500_000_000L;          // START this long after the start screen was seen
        long restartDeadlineNs = 10_000_000_000L;
        long retapNs = 1_500_000_000L;          // a dismiss tap that did nothing is repeated after this
        double pipeShiftS = 0;                  // pipes arrive this much later than the plan's timeline

        // Screen state from the title band (white pixels): playing about 0, game over overMin..startMin, start screen above.
        int titleX0 = 40, titleX1 = 1040, titleY0 = 380, titleY1 = 540, titleStride = 4;
        int white = 235;
        int overMin = 400;
        int startMin = 1500;

        // Game-over panel pixel (colour and tolerance per channel).
        int panelX = 180, panelY = 900;
        int panelR = 222, panelG = 215, panelB = 147;
        int panelTolR = 14, panelTolG = 14, panelTolB = 20;

        // Pipe sync check: tau seconds after START the pipe nearest the screen middle sits at
        // x = birdX + pipeSpeed * (pipeFirstS + pipeShiftS + pipeSpacingS * i - tau); its body must be green at pipeY.
        boolean pipeCheck = true;
        double pipeFirstS = 2.132;
        double pipeSpacingS = 1.505;
        double pipeSpeed = 585;
        int birdX = 320;
        int pipeY = 100;
        int pipeDx = 30;                        // three points across the body (-dx, 0, +dx), two of three must be green
        int pipeCount = 80;
        int pipeXMin = 60, pipeXMax = 1020;
        int greenRG = 40;                       // green minus red, green minus blue
        int greenGB = 80;
    }

    private final UiAutomation automation;
    private final UiDevice device;
    private final Config cfg;

    GamePlayer(UiAutomation automation, UiDevice device, Config cfg) {
        this.automation = automation;
        this.device = device;
        this.cfg = cfg;
    }

    /**
     * Plays for cfg.windowNs counted from the first START. offsetsNs are the tap times from START (the first is 0, the
     * START tap itself). A check (only in a gap of at least cfg.gapNs between taps, or every cfg.postCheckNs once the
     * list is used up) notices a death or a desync; then the game is restarted and the list starts again.
     */
    void playWindow(long[] offsetsNs) throws Exception {
        Log.i(TAG, "injector version=" + VERSION);
        long windowEnd = 0;
        boolean windowOver = false;
        for (int episode = 0; !windowOver; episode++) {
            long relaunch = System.nanoTime();
            long t0 = -1;
            if (episode > 0 && cfg.tapRestart) {
                t0 = tapRestartStart();
                Log.i(TAG, "episode=" + episode + " tap_restart " + (t0 < 0 ? "FAILED, relaunching"
                        : "to_start_ms=" + (t0 - relaunch) / 1_000_000L));
            }
            if (t0 < 0) {
                device.executeShellCommand("am force-stop " + cfg.pkg);
                device.executeShellCommand("am start -n " + cfg.pkg + "/" + cfg.activity);
                t0 = System.nanoTime() + cfg.startWaitNs;
            }
            if (episode == 0) {
                windowEnd = t0 + cfg.windowNs;
            }
            if (t0 >= windowEnd) {
                break;
            }
            Log.i(TAG, "episode=" + episode + " start relaunch_to_start_ms=" + (t0 - relaunch) / 1_000_000L
                    + " window_left_ms=" + (windowEnd - t0) / 1_000_000L);
            long nextCheck = t0 + cfg.checkNs;
            int i = 0;
            boolean dead = false;
            while (!dead) {
                long now = System.nanoTime();
                if (now >= windowEnd) {
                    windowOver = true;
                    break;
                }
                boolean listDone = i >= offsetsNs.length;
                long nextTap = listDone ? Long.MAX_VALUE : t0 + offsetsNs[i];
                if (now >= nextCheck && nextTap - now > cfg.gapNs) {
                    long c0 = System.nanoTime();
                    String state = runState(t0);
                    long c1 = System.nanoTime();
                    Log.i(TAG, "episode=" + episode + " check at_ms=" + (c0 - t0) / 1_000_000L
                            + " cost_ms=" + (c1 - c0) / 1_000_000L + " state=" + state);
                    nextCheck = c1 + (listDone ? cfg.postCheckNs : cfg.checkNs);
                    dead = !state.equals("ok");
                    continue;
                }
                long wake = Math.min(nextTap, windowEnd);
                if (nextCheck > now && nextCheck < nextTap - cfg.gapNs) {
                    wake = Math.min(wake, nextCheck);
                }
                sleepUntil(wake);
                if (!listDone && wake == nextTap) {
                    long start = System.nanoTime();
                    injectTap(cfg.x, cfg.y);
                    Log.i(TAG, "episode=" + episode + " tap=" + i + " late_us=" + (start - nextTap) / 1000);
                    i++;
                }
            }
            Log.i(TAG, "episode=" + episode + " end dead=" + dead + " taps_sent=" + i
                    + " at_ms=" + (System.nanoTime() - t0) / 1_000_000L);
        }
    }

    /** Replays taps at the given offsets on absolute deadlines, starting one second from now. No checks, no restart. */
    void replayTaps(long[] offsetsNs) {
        long t0 = System.nanoTime() + 1_000_000_000L;
        for (int i = 0; i < offsetsNs.length; i++) {
            long target = t0 + offsetsNs[i];
            sleepUntil(target);
            long start = System.nanoTime();
            injectTap(cfg.x, cfg.y);
            Log.i(TAG, "replay tap=" + i + " late_us=" + (start - target) / 1000);
        }
    }

    /**
     * Restart by tapping in the game after a death. Polls one screenshot at a time: game over is dismissed with one tap
     * once it has been showing for cfg.dismissNs (a tap sooner than about 0.5 s is ignored); a start screen returns the
     * time to tap START, cfg.tapWaitNs after it was seen; a run in progress (the list restarted the game by itself) is
     * left alone until it ends. Returns -1 after cfg.restartDeadlineNs without a start screen.
     */
    long tapRestartStart() {
        long deadline = System.nanoTime() + cfg.restartDeadlineNs;
        long overSeen = -1;
        long lastTap = 0;
        while (System.nanoTime() < deadline) {
            long c0 = System.nanoTime();
            int wc = titleWhite();
            long c1 = System.nanoTime();
            long mid = (c0 + c1) / 2;
            if (wc > cfg.startMin) {
                return mid + cfg.tapWaitNs;
            }
            if (wc > cfg.overMin) {
                if (overSeen < 0) {
                    overSeen = mid;
                }
                if (mid - overSeen >= cfg.dismissNs && c1 - lastTap > cfg.retapNs) {
                    injectTap(cfg.x, cfg.y);
                    lastTap = System.nanoTime();
                }
            } else {
                overSeen = -1;
            }
        }
        return -1;
    }

    /** Polls screenshots until the start screen shows; returns the time it was seen, or -1 after timeoutNs. */
    long waitStartScreen(long timeoutNs) {
        long deadline = System.nanoTime() + timeoutNs;
        while (System.nanoTime() < deadline) {
            long c0 = System.nanoTime();
            int wc = titleWhite();
            long c1 = System.nanoTime();
            if (wc > cfg.startMin) {
                return (c0 + c1) / 2;
            }
        }
        return -1;
    }

    /** One screenshot: count of white pixels in the title band (start screen about 2700, game over about 800, playing 0). */
    int titleWhite() {
        Bitmap bmp = automation.takeScreenshot();
        if (bmp == null) {
            return -1;
        }
        try {
            Bitmap soft = bmp.getConfig() == Bitmap.Config.HARDWARE ? bmp.copy(Bitmap.Config.ARGB_8888, false) : bmp;
            int white = 0;
            for (int py = cfg.titleY0; py < cfg.titleY1; py += cfg.titleStride) {
                for (int px = cfg.titleX0; px < cfg.titleX1; px += cfg.titleStride) {
                    int c = soft.getPixel(px, py);
                    if (Color.red(c) > cfg.white && Color.green(c) > cfg.white && Color.blue(c) > cfg.white) {
                        white++;
                    }
                }
            }
            return white;
        } finally {
            bmp.recycle();
        }
    }

    /**
     * One screenshot, two cheap pixel tests. "panel": the game-over panel is on screen. "desync": the run is not where
     * the course says it should be: pipes scroll at a fixed speed from the START tap, so at time tau after it the body of
     * the pipe nearest the middle of the screen must cover cfg.pipeY at its x; if that pixel is not green the game is
     * over or has been restarted out of phase. Returns "ok", "panel" or "desync".
     */
    String runState(long t0Ns) {
        long c0 = System.nanoTime();
        Bitmap bmp = automation.takeScreenshot();
        long c1 = System.nanoTime();
        if (bmp == null) {
            return "ok";
        }
        try {
            Bitmap soft = bmp.getConfig() == Bitmap.Config.HARDWARE ? bmp.copy(Bitmap.Config.ARGB_8888, false) : bmp;
            int px = soft.getPixel(cfg.panelX, cfg.panelY);
            if (Math.abs(Color.red(px) - cfg.panelR) < cfg.panelTolR
                    && Math.abs(Color.green(px) - cfg.panelG) < cfg.panelTolG
                    && Math.abs(Color.blue(px) - cfg.panelB) < cfg.panelTolB) {
                return "panel";
            }
            if (!cfg.pipeCheck) {
                return "ok";
            }
            int mid = soft.getWidth() / 2;
            double tau = ((c0 + c1) / 2 - t0Ns) / 1e9;
            double best = Double.MAX_VALUE;
            int bestX = -1;
            for (int i = 0; i < cfg.pipeCount; i++) {
                double x = cfg.birdX + cfg.pipeSpeed * ((cfg.pipeFirstS + cfg.pipeShiftS + cfg.pipeSpacingS * i) - tau);
                if (x >= cfg.pipeXMin && x <= cfg.pipeXMax && Math.abs(x - mid) < best) {
                    best = Math.abs(x - mid);
                    bestX = (int) Math.round(x);
                }
            }
            if (bestX < 0) {
                return "ok";
            }
            int greens = 0;
            for (int dx = -cfg.pipeDx; dx <= cfg.pipeDx; dx += cfg.pipeDx) {
                int g = soft.getPixel(Math.max(0, Math.min(soft.getWidth() - 1, bestX + dx)), cfg.pipeY);
                if (Color.green(g) - Color.red(g) > cfg.greenRG && Color.green(g) - Color.blue(g) > cfg.greenGB) {
                    greens++;
                }
            }
            return greens >= 2 ? "ok" : "desync";
        } finally {
            bmp.recycle();
        }
    }

    void sleepUntil(long targetNs) {
        long now;
        while ((now = System.nanoTime()) < targetNs) {
            LockSupport.parkNanos(targetNs - now);
        }
    }

    /** DOWN then UP, asynchronous (does not wait for the input dispatcher). */
    void injectTap(int x, int y) {
        long downTime = SystemClock.uptimeMillis();
        MotionEvent down = MotionEvent.obtain(downTime, downTime, MotionEvent.ACTION_DOWN, x, y, 0);
        down.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        automation.injectInputEvent(down, false);
        down.recycle();

        MotionEvent up = MotionEvent.obtain(downTime, SystemClock.uptimeMillis(), MotionEvent.ACTION_UP, x, y, 0);
        up.setSource(InputDevice.SOURCE_TOUCHSCREEN);
        automation.injectInputEvent(up, false);
        up.recycle();
    }
}
