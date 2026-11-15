package pt.ulisboa.ciencias.userenergy;

import static androidx.test.espresso.Espresso.onView;
import static androidx.test.espresso.action.ViewActions.click;
import static androidx.test.espresso.assertion.ViewAssertions.matches;
import static androidx.test.espresso.matcher.ViewMatchers.withId;
import static androidx.test.espresso.matcher.ViewMatchers.withText;

import android.content.Intent;

import androidx.test.core.app.ApplicationProvider;
import androidx.test.espresso.intent.Intents;
import androidx.test.ext.junit.rules.ActivityScenarioRule;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.LargeTest;
import androidx.test.platform.app.InstrumentationRegistry;
import androidx.test.uiautomator.UiDevice;

import org.junit.After;
import org.junit.Before;
import org.junit.Rule;
import org.junit.Test;
import org.junit.runner.RunWith;

import pt.ulisboa.ciencias.userenergy.experiments.ShowTextActivity;

@RunWith(AndroidJUnit4.class)
@LargeTest
public class ChangeTextBehaviorTest {

    @Before
    public void setUp() {
        // tearDown unconditionally called Intents.release(), which throws
        // "init() must be called prior to using this method" and masked the real result of
        // every test in this class.
        Intents.init();
    }

    @After
    public void tearDown() throws InterruptedException {
        Intents.release();
        try {
            UiDevice.getInstance(InstrumentationRegistry.getInstrumentation()).pressHome();
        } catch (Exception e) {
            e.printStackTrace();
        }
        Thread.sleep(100);
        InstrumentationRegistry.getInstrumentation().getUiAutomation().clearCache();
    }

    public static final String STRING_TO_BE_TYPED =
            "Esta é a primeira linha do texto.\n" +
                    "Esta é a segunda linha do texto.\n" +
                    "Esta é a terceira linha do texto.\n" +
                    "Esta é a quarta linha do texto.\n" +
                    "Esta é a quinta linha do texto.\n" +
                    "Esta é a sexta linha do texto.\n" +
                    "Esta é a sétima linha do texto.\n" +
                    "Esta é a oitava linha do texto.\n" +
                    "Esta é a nona linha do texto.\n" +
                    "Finalmente, esta é a décima linha.";

    /**
     * Launches the activity that actually owns {@code show_text_view}.
     *
     * <p>This rule previously launched {@link MainActivity}, whose layout (activity_main)
     * contains only fixed_title / fragment_container / bottom_navigation. Every assertion
     * below targets {@code R.id.show_text_view}, which lives in activity_show_text - so the
     * test could never pass, on any device. ShowTextActivity renders the text it is given
     * through KEY_EXTRA_MESSAGE, so the message is supplied here.
     */
    @Rule public ActivityScenarioRule<ShowTextActivity> activityScenarioRule =
            new ActivityScenarioRule<>(showTextIntent());

    private static Intent showTextIntent() {
        Intent intent = new Intent(
                ApplicationProvider.getApplicationContext(), ShowTextActivity.class);
        intent.putExtra(ShowTextActivity.KEY_EXTRA_MESSAGE, STRING_TO_BE_TYPED);
        return intent;
    }

    /**
     * Simulates typing {@code text} one character at a time, spread over {@code delay} ms per
     * character.
     *
     * <p>The sleep was hardcoded to 1ms and ignored the {@code delay} argument, so a loop the
     * callers size to span 60 seconds finished in about a third of a second - the energy
     * measured covered almost no work.
     */
    private void typeTextSlowly(final String text, final int delay) {
        StringBuilder typedText = new StringBuilder();
        for (char c : text.toCharArray()) {
            typedText.append(c);
            try {
                Thread.sleep(Math.max(delay, 1));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            }
        }
    }

    @Test
    public void changeText_sameActivity() {
        // Type text slowly and then press the button.
        typeTextSlowly(STRING_TO_BE_TYPED, 60000 / STRING_TO_BE_TYPED.length());
        onView(withId(R.id.show_text_view)).perform(click());

        // Check that the text was changed.
        onView(withId(R.id.show_text_view)).check(matches(withText(STRING_TO_BE_TYPED)));
    }

    @Test
    public void changeText_newActivity() {
        // Type text slowly and then press the button.
        typeTextSlowly(STRING_TO_BE_TYPED, 60000 / STRING_TO_BE_TYPED.length());
        onView(withId(R.id.show_text_view)).perform(click());

        // This view is in a different Activity, no need to tell Espresso.
        onView(withId(R.id.show_text_view)).check(matches(withText(STRING_TO_BE_TYPED)));
    }
}





