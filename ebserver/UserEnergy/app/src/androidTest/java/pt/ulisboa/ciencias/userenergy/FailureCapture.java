package pt.ulisboa.ciencias.userenergy;

import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;

import org.junit.rules.TestRule;
import org.junit.runner.Description;
import org.junit.runners.model.Statement;

import java.io.File;
import java.io.FileWriter;
import java.io.PrintWriter;
import java.io.StringWriter;

/**
 * Captures what was actually on screen the moment a test failed.
 *
 * <p>A UI-automation failure reaches the host as one line of text - "Could not find the first
 * chat item." - which does not say whether the app was still loading, showing a consent
 * dialog, logged out, or blocked by an anti-automation screen. Those four causes need four
 * different fixes, and 21,600 retries went by without it being possible to tell them apart.
 *
 * <p>This is a {@link TestRule} rather than a {@code TestWatcher} on purpose. JUnit invokes a
 * watcher's {@code failed()} hook <em>after</em> the {@code @After} methods, and teardown
 * calls {@code pressHome()} - so by the time a watcher ran, the evidence would be the
 * launcher. The rule wraps the statement, captures before anything else can change the
 * screen, and only then goes home. {@code pressHome()} therefore lives here instead of in
 * {@code BaseWriteTest.tearDown()}; it still runs on every test, pass or fail.
 *
 * <p>Nothing is written when a test passes, so the measured energy window is unaffected: a
 * screenshot costs ~100 ms of CPU and a file write, which would otherwise land inside every
 * single run's measurement.
 */
public class FailureCapture implements TestRule {

    /** Names are fixed so the host side can pull them without being told. */
    public static final String SCREENSHOT_NAME = "failure.png";
    public static final String HIERARCHY_NAME = "failure.xml";
    public static final String SUMMARY_NAME = "failure.txt";

    @Override
    public Statement apply(Statement base, Description description) {
        return new Statement() {
            @Override
            public void evaluate() throws Throwable {
                try {
                    base.evaluate();
                } catch (Throwable failure) {
                    // Never let a capture problem replace the real failure: the original
                    // throwable is what tells the host the run is invalid.
                    try {
                        capture(description, failure);
                    } catch (Throwable ignored) {
                        ignored.printStackTrace();
                    }
                    throw failure;
                } finally {
                    goHome();
                }
            }
        };
    }

    private static void capture(Description description, Throwable failure) {
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

        // The app under test owns this directory and the host pulls from it with `run-as`,
        // the same route the BatteryManager CSV already uses. Writing to /sdcard directly is
        // blocked by scoped storage on Android 11+.
        File dir = InstrumentationRegistry.getInstrumentation().getTargetContext()
                .getExternalFilesDir(null);
        if (dir == null) {
            System.out.println("FailureCapture: no external files dir; nothing captured");
            return;
        }

        File png = new File(dir, SCREENSHOT_NAME);
        File xml = new File(dir, HIERARCHY_NAME);
        File txt = new File(dir, SUMMARY_NAME);

        // Stale captures from an earlier failure must not be mistaken for this one's, and
        // the host deletes after pulling - but a pull can fail, so clear here too.
        png.delete();
        xml.delete();
        txt.delete();

        String foreground = "unknown";
        try {
            foreground = String.valueOf(device.getCurrentPackageName());
        } catch (Throwable ignored) { }

        // The hierarchy dump is the more useful of the two: it names every node's
        // resource-id, text, content-desc and bounds, which is what a broken UiSelector
        // actually needs. The PNG shows dialogs and rendering state the dump flattens.
        try {
            device.dumpWindowHierarchy(xml);
        } catch (Throwable t) {
            t.printStackTrace();
        }
        try {
            device.takeScreenshot(png);
        } catch (Throwable t) {
            t.printStackTrace();
        }

        StringWriter stack = new StringWriter();
        failure.printStackTrace(new PrintWriter(stack));
        try (FileWriter w = new FileWriter(txt, false)) {
            w.write("test             : " + description.getClassName()
                    + "#" + description.getMethodName() + "\n");
            w.write("captured_at_ms   : " + System.currentTimeMillis() + "\n");
            w.write("foreground_pkg   : " + foreground + "\n");
            w.write("display          : " + device.getDisplayWidth() + "x"
                    + device.getDisplayHeight() + "\n");
            // Orientation is not recorded anywhere else in the pipeline, and auto-rotate is
            // on, so a landscape failure would otherwise be indistinguishable from any other.
            w.write("display_rotation : " + device.getDisplayRotation() + "\n");
            w.write("screenshot       : " + png.exists() + "\n");
            w.write("hierarchy        : " + xml.exists() + "\n");
            w.write("\n" + stack);
        } catch (Throwable t) {
            t.printStackTrace();
        }

        System.out.println("FailureCapture: wrote " + SUMMARY_NAME + "/" + SCREENSHOT_NAME
                + "/" + HIERARCHY_NAME + " (foreground=" + foreground + ")");
    }

    private static void goHome() {
        try {
            UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()).pressHome();
            Thread.sleep(100);
        } catch (Exception e) {
            e.printStackTrace();
        }
    }
}
