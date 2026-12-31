package dev.anchorlight.sparrow;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.MediaPlayer;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class SparrowNotificationsTest {
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final NotificationManager manager = context.getSystemService(NotificationManager.class);

    @Before @After public void forget() {
        manager.deleteNotificationChannel(SparrowNotifications.CHANNEL);
        manager.deleteNotificationChannel("general_channel_id");
    }

    // Shaped like the ones Chrome hands over.
    private Notification.Builder fromBrowser() {
        return new Notification.Builder(context, "general_channel_id").setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("Ada in #general").setContentText("Hello").setSubText("app.sparrowapp.au");
    }

    @Test public void theWebAddressIsGoneAndTheWordsStay() {
        Notification shown = SparrowNotifications.prepare(context, fromBrowser().setPublicVersion(fromBrowser().build()).build());
        for (Notification n : new Notification[] { shown, shown.publicVersion }) {
            assertNull(n.extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
            assertEquals("Ada in #general", n.extras.getCharSequence(Notification.EXTRA_TITLE).toString());
            assertEquals("Hello", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString());
            assertEquals(SparrowNotifications.CHANNEL, n.getChannelId());
        }
    }

    @Test public void theChannelPlaysSparrowsSound() throws Exception {
        SparrowNotifications.addChannel(context, manager, "General");
        NotificationChannel channel = manager.getNotificationChannel(SparrowNotifications.CHANNEL);
        assertEquals(NotificationManager.IMPORTANCE_HIGH, channel.getImportance());
        MediaPlayer player = new MediaPlayer();
        try {
            player.setDataSource(context, channel.getSound()); // throws if the sound is not in the app
            player.prepare();
            assertTrue(player.getDuration() > 100);
        } finally {
            player.release();
        }
    }

    @Test public void theOldChannelIsReplaced() {
        manager.createNotificationChannel(new NotificationChannel("general_channel_id", "General", NotificationManager.IMPORTANCE_DEFAULT));
        SparrowNotifications.addChannel(context, manager, "General");
        assertNull(manager.getNotificationChannel("general_channel_id"));
        assertNotNull(manager.getNotificationChannel(SparrowNotifications.CHANNEL));
    }
}
