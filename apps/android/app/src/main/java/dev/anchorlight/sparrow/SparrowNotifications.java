package dev.anchorlight.sparrow;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.media.AudioAttributes;
import android.net.Uri;

import androidx.annotation.NonNull;

import com.google.androidbrowserhelper.trusted.DelegationService;

import java.util.Locale;

/**
 * The browser hands Sparrow's notifications to this app to show. It writes the
 * web address on each one and has no sound of its own, so both are put right here.
 */
public class SparrowNotifications extends DelegationService {
    // Android never lets an app change a channel's sound or importance once a phone
    // has it. To change either, use a new id here and delete this one.
    static final String CHANNEL = "sparrow_alerts";

    @Override
    @SuppressWarnings("MissingPermission") // the check for it is the first line
    public boolean onNotifyNotificationWithChannel(@NonNull String tag, int id, @NonNull Notification notification, @NonNull String channelName) {
        if (!onAreNotificationsEnabled(channelName)) return false;
        getSystemService(NotificationManager.class).notify(tag, id, prepare(this, notification));
        return true;
    }

    @Override
    public boolean onAreNotificationsEnabled(@NonNull String channelName) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        addChannel(this, manager, channelName);
        return manager.areNotificationsEnabled()
                && manager.getNotificationChannel(CHANNEL).getImportance() != NotificationManager.IMPORTANCE_NONE;
    }

    /** Takes the web address off, and moves the notification to Sparrow's own channel. */
    static Notification prepare(Context context, Notification notification) {
        Notification.Builder builder = Notification.Builder.recoverBuilder(context, notification)
                .setSubText(null)
                .setChannelId(CHANNEL);
        // What the lock screen shows when it hides what notifications say.
        if (notification.publicVersion != null) builder.setPublicVersion(prepare(context, notification.publicVersion));
        return builder.build();
    }

    /** Adds the channel with Sparrow's sound, in place of the plain one earlier builds used. */
    static void addChannel(Context context, NotificationManager manager, String oldName) {
        String oldId = oldName.toLowerCase(Locale.ROOT).replace(' ', '_') + "_channel_id"; // as the library names it
        NotificationChannel old = manager.getNotificationChannel(oldId);
        if (manager.getNotificationChannel(CHANNEL) == null) {
            // Someone who had switched the old one off keeps it off.
            boolean off = old != null && old.getImportance() == NotificationManager.IMPORTANCE_NONE;
            NotificationChannel channel = new NotificationChannel(CHANNEL, context.getString(R.string.channel_alerts),
                    off ? NotificationManager.IMPORTANCE_NONE : NotificationManager.IMPORTANCE_HIGH);
            // By name, because the number in R can change from one build to the next.
            channel.setSound(Uri.parse("android.resource://" + context.getPackageName() + "/raw/sparrow_chirp"),
                    new AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build());
            channel.enableVibration(true);
            manager.createNotificationChannel(channel);
        }
        if (old != null) manager.deleteNotificationChannel(oldId);
    }
}
