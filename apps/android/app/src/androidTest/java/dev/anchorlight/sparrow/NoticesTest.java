package dev.anchorlight.sparrow;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.media.MediaPlayer;
import android.net.Uri;
import android.service.notification.StatusBarNotification;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class NoticesTest {
    private static final String NEST = "11111111-2222-4333-8444-555555555555", CHANNEL = "99999999-2222-4333-8444-555555555555";
    private final Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
    private final NotificationManager manager = context.getSystemService(NotificationManager.class);

    @Before @After public void forget() {
        manager.cancelAll();
        manager.deleteNotificationChannel(Notices.CHANNEL);
        manager.deleteNotificationChannel("general_channel_id");
    }

    private JSONObject message(String from, String body) throws Exception {
        return new JSONObject().put("title", from + " in #general").put("body", body).put("tag", CHANNEL).put("from", from).put("place", "#general").put("nestId", NEST).put("channelId", CHANNEL);
    }
    private Notification shown(String title) throws Exception {
        for (int i = 0; i < 50; i++) {
            for (StatusBarNotification n : manager.getActiveNotifications())
                if (title.contentEquals(n.getNotification().extras.getCharSequence(Notification.EXTRA_TITLE, ""))) return n.getNotification();
            Thread.sleep(100);
        }
        throw new AssertionError("no notification says: " + title);
    }

    @Test public void aMessageShowsWithoutAWebAddress() throws Exception {
        Notices.show(context, message("Ada", "Hello"), false);
        Notification n = shown("Ada in #general");
        assertEquals("Hello", n.extras.getCharSequence(Notification.EXTRA_TEXT).toString());
        assertNull(n.extras.getCharSequence(Notification.EXTRA_SUB_TEXT));
        assertEquals(Notices.CHANNEL, n.getChannelId());
    }

    @Test public void messagesInOneChannelShareANotification() throws Exception {
        Notices.show(context, message("Ada", "One"), false);
        shown("Ada in #general");
        Notices.show(context, message("Bob", "Two"), false);
        Notification n = shown("2 new messages in #general");
        assertEquals("Ada: One\nBob: Two", n.extras.getCharSequence(Notification.EXTRA_BIG_TEXT).toString());
        assertEquals(1, manager.getActiveNotifications().length);
    }

    @Test public void itPlaysSparrowsSound() throws Exception {
        Notices.addChannel(context);
        NotificationChannel channel = manager.getNotificationChannel(Notices.CHANNEL);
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
        Notices.addChannel(context);
        assertNull(manager.getNotificationChannel("general_channel_id"));
        assertNotNull(manager.getNotificationChannel(Notices.CHANNEL));
    }

    @Test public void itOnlyEverOpensSparrow() throws Exception {
        assertEquals("https://app.sparrowapp.au/?open=" + NEST + "." + CHANNEL, at(message("Ada", "x").toString(), null));
        assertEquals("https://app.sparrowapp.au/?open=" + NEST + ".events", at(new JSONObject().put("nestId", NEST).put("events", true).toString(), null));
        assertEquals("https://app.sparrowapp.au/", at("{\"nestId\":\"x&evil=1\"}", null));
        assertEquals("https://app.sparrowapp.au/invite/abc", at(null, "https://app.sparrowapp.au/invite/abc"));
        for (String bad : new String[] { "https://example.com/", "http://app.sparrowapp.au/", "https://app.sparrowapp.au.example.com/", "https://app.sparrowapp.au@example.com/", "javascript:alert(1)", "file:///etc/hosts" })
            assertEquals("https://app.sparrowapp.au/", at(null, bad));
    }
    private String at(String to, String link) {
        Intent intent = new Intent();
        if (to != null) intent.putExtra(MainActivity.EXTRA_TO, to);
        if (link != null) intent.setData(Uri.parse(link));
        return MainActivity.address(intent);
    }
}
