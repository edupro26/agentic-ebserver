package pt.ulisboa.ciencias.userenergy;

import static android.hardware.camera2.CameraCharacteristics.FLASH_INFO_STRENGTH_MAXIMUM_LEVEL;

import android.content.Context;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;

import androidx.test.espresso.intent.Intents;
import androidx.test.ext.junit.rules.ActivityScenarioRule;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject;
import androidx.test.uiautomator.UiObjectNotFoundException;
import androidx.test.uiautomator.UiSelector;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

import pt.ulisboa.ciencias.userenergy.experiments.FlashlightActivity;

@RunWith(AndroidJUnit4.class)
public class FlashlightTest {

    private Handler flashlightHandler;

    enum Duration {
        S15(15 * 1000), S30(30 * 1000), S60(60 * 1000);

        final int value;

        Duration(int i) {
            this.value = i;
        }
    }

    enum FlashPower {
        MAX(1), HALF(0.5f), QUARTER(0.25f), MIN(0.1f), OFF(-1f);
        final float value;

        FlashPower(float i) {
            this.value = i;
        }
    }

    private int calcIntensity(FlashPower flashPower, int max_brightness) {
        int force = (int) Math.ceil(flashPower.value * max_brightness);
        return Math.max(force, 1);
    }

    @Rule
    public ActivityScenarioRule<FlashlightActivity> activityScenarioRule =
            new ActivityScenarioRule<>(FlashlightActivity.class);

    @Before
    public void intentsInit() {
        Intents.init();
        flashlightHandler = new Handler(Looper.getMainLooper());
    }

    @After
    public void intentsTeardown() throws InterruptedException {
        Intents.release();
        try {
            UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()).pressHome();
        } catch (Exception e) {
            e.printStackTrace();
        }
        Thread.sleep(100);
    }

    @Test
    public void runtest() {

        String duration = InstrumentationRegistry.getArguments().getString("duration");
        String power = InstrumentationRegistry.getArguments().getString("flashpower");
        //String duration = "S15";
        //String power = "half";
        FlashPower powerEnum = null;
        Duration d = null;
        try{
            d = Duration.valueOf(duration.toUpperCase());
            powerEnum = FlashPower.valueOf(power.toUpperCase());
        }catch (Exception e) {
            e.printStackTrace();
            throw new AssertionError("Test failed due to exception: " + e.getMessage(), e);
        }



        if(powerEnum != FlashPower.OFF){
            try {
                FlashlightActivity flashlightActivity = startFlashlightTestActivity();
                turnOnFlashlightForTest(flashlightActivity, powerEnum, d.value);

                flashlightActivity.finish();
            } catch (CameraAccessException e) {
                throw new RuntimeException(e);
            }
        }else{
            FlashlightActivity activity = startFlashlightTestActivity();

            try {
                CameraManager cameraManager =
                        (CameraManager) activity.getSystemService(Context.CAMERA_SERVICE);
                turnOffFlashlightForTest(cameraManager);
                Thread.sleep(d.value);
            } catch (InterruptedException e) {
                e.printStackTrace();
            }
            activity.finish();
        }
    }


    public void turnOnFlashlightForTest(FlashlightActivity activity,
                                        FlashPower flashPower,
                                        long duration) throws CameraAccessException {
        try {
            CameraManager cameraManager =
                    (CameraManager) activity.getSystemService(Context.CAMERA_SERVICE);
            String cameraId = cameraManager.getCameraIdList()[0];

            // Ask the hardware whether intensity is adjustable before trying to adjust it.
            //
            // FLASH_INFO_STRENGTH_MAXIMUM_LEVEL is 1 on torches with no intensity control -
            // the Redmi Note 15 reports exactly that - and on those devices
            // turnOnTorchWithStrengthLevel throws IllegalArgumentException for *every* level,
            // because the capability is absent rather than the argument being wrong. The old
            // code caught that and fell back to a Quick Settings tile that does not exist on
            // HyperOS; its two pressBack() calls closed FlashlightActivity, the torch never
            // lit, and the test still reported OK - a full cell of energy data for a workload
            // that never happened.
            Integer maxLevel = cameraManager.getCameraCharacteristics(cameraId)
                    .get(FLASH_INFO_STRENGTH_MAXIMUM_LEVEL);
            boolean canVaryIntensity = maxLevel != null && maxLevel > 1;

            if (canVaryIntensity) {
                int selectedIntensity = calcIntensity(flashPower, maxLevel);
                System.out.println("Flashlight: intensity " + selectedIntensity
                        + "/" + maxLevel + " for " + flashPower);
                cameraManager.turnOnTorchWithStrengthLevel(cameraId, selectedIntensity);
            } else {
                // Binary torch: every non-OFF flashpower produces the same physical output,
                // so the flashpower factor is not measurable on this hardware.
                System.out.println("Flashlight: no intensity control (maxLevel=" + maxLevel
                        + "); driving plain on/off for " + flashPower);
                cameraManager.setTorchMode(cameraId, true);
            }

            // The torch must be on for exactly `duration`. An earlier version slept the full
            // duration and *then* scheduled the turn-off another duration later, on a handler
            // that dies with the test - so the torch burned for 2x the window and was usually
            // left on afterwards.
            Thread.sleep(duration);
            turnOffFlashlightForTest(cameraManager);

        } catch (CameraAccessException | IllegalArgumentException e) {
            // Never swallow this. A torch that silently failed to light still produces a
            // complete, plausible-looking set of energy measurements for a workload that
            // never ran - which is exactly how 1,005 bad Instagram runs were collected.
            throw new AssertionError(
                    "Flashlight could not be driven (" + e.getClass().getSimpleName() + ": "
                            + e.getMessage() + "). Energy measured now would not reflect "
                            + "flashpower-" + flashPower.name().toLowerCase() + ".", e);
        } catch (InterruptedException e) {
            throw new RuntimeException(e);
        }
    }

    public void turnOffFlashlightForTest(CameraManager cameraManager) {
        try {
            String cameraId = cameraManager.getCameraIdList()[0];
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                cameraManager.setTorchMode(cameraId, false);
            }
        } catch (CameraAccessException e) {
            e.printStackTrace();
        }
    }

    public FlashlightActivity startFlashlightTestActivity() {
        final FlashlightActivity[] activity = new FlashlightActivity[1];
        activityScenarioRule.getScenario().onActivity(activityInstance ->
                activity[0] = activityInstance);
        return activity[0];
    }

    private void toggleFlashlightViaQuickSettings(long onDurationMs) {
        UiDevice device = UiDevice.getInstance(
                androidx.test.platform.app.InstrumentationRegistry.getInstrumentation());
        try {
            int w = device.getDisplayWidth();
            int h = device.getDisplayHeight();

            // Open Quick Settings fully (two pulls)
            device.swipe(w / 2, 0, w / 2, h / 2, 20);
            Thread.sleep(150);
            device.swipe(w / 2, 0, w / 2, h / 2, 20);
            Thread.sleep(250);

            //  look for "Flash" in text or content-desc
            UiObject tile = device.findObject(new UiSelector().textContains("Flash"));
            if (!tile.exists()) {
                tile = device.findObject(new UiSelector().descriptionContains("Flash"));
            }

            if (tile.exists()) {
                tile.click();                 // ON
                Thread.sleep(onDurationMs);   // keep it on for your duration
                tile.click();                 // OFF
            } else {

                device.click(w / 2, h / 2);
                Thread.sleep(onDurationMs);
            }

        } catch (UiObjectNotFoundException | InterruptedException ignored) {

        } finally {
            try { device.pressBack(); } catch (Exception ignored) {}
            try { device.pressBack(); } catch (Exception ignored) {}
        }
    }

}
