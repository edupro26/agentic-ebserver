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
import pt.ulisboa.ciencias.userenergy.experiments.SignalActivity;

@LargeTest
@RunWith(AndroidJUnit4.class)
public class SignalTest extends BaseWriteTest {

    private static final String SIGNAL_PACKAGE_NAME = "org.thoughtcrime.securesms";
    private static final long AUTOMATION_DELAY = 2 * 1000;

    @Rule
    public ActivityScenarioRule<SignalActivity> activityScenarioRule =
            new ActivityScenarioRule<>(SignalActivity.class);

    @Test
    public void sendmessage() throws InterruptedException, UiObjectNotFoundException {
        TextMessage msg = parseMessageArg();
        String chat = parseChatArg();

        ActivityScenario<SignalActivity> scenario = activityScenarioRule.getScenario();
        UiDevice device = UiDevice.getInstance(InstrumentationRegistry.getInstrumentation());

        scenario.onActivity(activity -> {
            Intent launchIntent = activity.getPackageManager()
                    .getLaunchIntentForPackage(SIGNAL_PACKAGE_NAME);
            if (launchIntent != null) {
                activity.startActivity(launchIntent);
            }
        });

        device.waitForIdle(AUTOMATION_DELAY);

        // Finding the conversation list by "whatever is scrollable" is not safe: a
        // RecyclerView reports scrollable=false while its contents fit on screen. With a
        // single conversation in the list, nothing on Signal's home screen matches
        // scrollable(true), the lookup finds no chat list at all, and the run dies -
        // 231 runs across 16 cells were lost to exactly this on 2026-11-20, every one of
        // them with Signal open and the conversation plainly visible in the screenshot
        // FailureCapture saved.
        //
        // The scrollable path is tried first and unchanged, so any run that passed before
        // behaves identically; the id-based lookup only runs where the old one gave up.
        UiScrollable chatList = new UiScrollable(new UiSelector().scrollable(true).instance(0));
        boolean scrollableList = chatList.waitForExists(AUTOMATION_DELAY);

        if (!scrollableList) {
            UiObject listContainer = device.findObject(
                    new UiSelector().resourceId(SIGNAL_PACKAGE_NAME + ":id/list"));
            if (!listContainer.waitForExists(AUTOMATION_DELAY)) {
                throw new UiObjectNotFoundException("Chat list not found in " + SIGNAL_PACKAGE_NAME);
            }
        }

        if (!openNamedChat(device, chat)) {
            if (scrollableList) {
                chatList.getChildByInstance(new UiSelector().clickable(true), 0).click();
            } else {
                // The row's title TextView is not itself clickable, but UiObject.click()
                // taps the node's centre, which lands on the row and opens it. The avatar
                // is the clickable node and serves as a fallback.
                UiObject firstRow = device.findObject(new UiSelector()
                        .resourceId(SIGNAL_PACKAGE_NAME + ":id/conversation_list_item_name")
                        .instance(0));
                if (!firstRow.exists()) {
                    firstRow = device.findObject(new UiSelector()
                            .resourceId(SIGNAL_PACKAGE_NAME + ":id/conversation_list_item_avatar")
                            .instance(0));
                }
                if (!firstRow.exists()) {
                    throw new UiObjectNotFoundException(
                            "Conversation list is present but holds no conversation row in "
                                    + SIGNAL_PACKAGE_NAME);
                }
                firstRow.click();
            }
        }

        UiObject messageField = device.findObject(new UiSelector().className("android.widget.EditText"));
        if (messageField.waitForExists(5000)) {
            typeMessage(device, messageField, msg);
            sendAndVerify(device, messageField, msg);
        }

        Thread.sleep(250);

        try {
            device.executeShellCommand("am force-stop " + SIGNAL_PACKAGE_NAME);
        } catch (IOException e) {
            throw new RuntimeException(e);
        }

        Thread.sleep(1000);
    }
}
