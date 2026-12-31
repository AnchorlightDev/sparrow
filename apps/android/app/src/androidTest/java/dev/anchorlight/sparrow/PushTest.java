package dev.anchorlight.sparrow;

import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assume.assumeNotNull;

import android.util.Log;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Asks Google for a real address. open-test.sh then sends a real notification to it. */
@RunWith(AndroidJUnit4.class)
public class PushTest {
    @Test public void thisPhoneGetsAnAddress() throws Exception {
        String key = InstrumentationRegistry.getArguments().getString("key");
        assumeNotNull(key);
        CountDownLatch answered = new CountDownLatch(1);
        String[] problem = { "no answer" };
        JSONObject[] device = { null };
        Push.waiting = (d, p) -> { device[0] = d; problem[0] = p; answered.countDown(); };
        Push.turnOn(InstrumentationRegistry.getInstrumentation().getTargetContext(), key, "https://api.example.invalid/push/renew");
        answered.await(60, TimeUnit.SECONDS);
        Push.waiting = null;
        assertNull(problem[0]);
        assertTrue(device[0].getString("endpoint").startsWith("https://fcm.googleapis.com/"));
        Log.i("SparrowPushTest", device[0].toString().replace("\\/", "/"));
    }
}
