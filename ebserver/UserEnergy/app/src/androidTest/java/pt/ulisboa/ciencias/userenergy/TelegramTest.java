package pt.ulisboa.ciencias.userenergy;

import android.content.Intent;

import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.rules.ActivityScenarioRule;
import androidx.test.filters.LargeTest;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;
import androidx.test.uiautomator.UiObject;
import androidx.test.uiautomator.UiObjectNotFoundException;
import androidx.test.uiautomator.UiScrollable;
import androidx.test.uiautomator.UiSelector;
import androidx.test.ext.junit.runners.AndroidJUnit4;

import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.io.IOException;
import pt.ulisboa.ciencias.userenergy.experiments.TelegramActivity;

@LargeTest
@RunWith(AndroidJUnit4.class)
public class TelegramTest extends BaseWriteTest {

    private static final String TELEGRAM_PACKAGE_NAME = "org.telegram.messenger";
    private static final long AUTOMATION_DELAY = 2 * 1000;

    @Rule
    public ActivityScenarioRule<TelegramActivity> activityScenarioRule =
            new ActivityScenarioRule<>(TelegramActivity.class);

    @Test
    public void sendmessage() throws InterruptedException, UiObjectNotFoundException {
        TextMessage msg = parseMessageArg();
        String chat = parseChatArg();

        ActivityScenario<TelegramActivity> scenario = activityScenarioRule.getScenario();
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

        scenario.onActivity(activity -> {
            Intent launchIntent = activity.getPackageManager()
                    .getLaunchIntentForPackage(TELEGRAM_PACKAGE_NAME);
            if (launchIntent != null) {
                activity.startActivity(launchIntent);
            }
        });

        device.waitForIdle(AUTOMATION_DELAY);

        UiScrollable chatList = new UiScrollable(new UiSelector().scrollable(true).instance(0));
        if (!chatList.waitForExists(AUTOMATION_DELAY)) {
            throw new UiObjectNotFoundException("Chat list not found in " + TELEGRAM_PACKAGE_NAME);
        }
        if (!openNamedChat(device, chat)) {
            openFirstChat(device, chatList);
        }

        UiObject messageField = device.findObject(new UiSelector().className("android.widget.EditText"));
        if (messageField.waitForExists(5000)) {
            typeMessage(device, messageField, msg);
            sendAndVerify(device, messageField, msg);
        }
 
        Thread.sleep(250);

        try {
            device.executeShellCommand("am force-stop " + TELEGRAM_PACKAGE_NAME);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }

        Thread.sleep(1000);
    }

    /**
     * Opens the first conversation in the chat list.
     *
     * <p>Telegram draws its chat rows as custom cells that are not reported as
     * {@code clickable} in the accessibility tree, so selecting by {@code clickable(true)}
     * (which works for WhatsApp's contact_row_container) throws UiObjectNotFoundException.
     * This falls back to the first child of the list, and finally to a tap at the row's
     * centre, so the test works regardless of how the cells expose themselves.
     */
    private static void openFirstChat(UiDevice device, UiScrollable chatList)
            throws UiObjectNotFoundException {
        try {
            chatList.getChildByInstance(new UiSelector().clickable(true), 0).click();
            return;
        } catch (UiObjectNotFoundException ignored) {
            // Cells are not exposed as clickable; fall through.
        }

        UiObject firstRow = chatList.getChild(new UiSelector().index(0));
        if (firstRow.exists()) {
            try {
                firstRow.click();
                return;
            } catch (UiObjectNotFoundException ignored) {
                // Fall through to a coordinate tap.
            }
        }

        android.graphics.Rect bounds = chatList.getVisibleBounds();
        // First row sits just below the list's top edge; tap a little way into it.
        int x = bounds.centerX();
        int y = bounds.top + (int) (device.getDisplayHeight() * 0.08);
        if (!device.click(x, y)) {
            throw new UiObjectNotFoundException(
                    "Could not open the first Telegram chat (tried clickable child, first child, and tap at "
                            + x + "," + y + ")");
        }
    }
}
