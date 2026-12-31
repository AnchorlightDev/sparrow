package dev.anchorlight.sparrow;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/** Shows Sparrow's notifications. The same rules as apps/web/public/push-sw.js, for browsers. */
final class Notices {
    // Android never lets an app change a channel's sound or importance once a phone
    // has it. To change either, use a new id here and delete this one.
    static final String CHANNEL = "sparrow_alerts";
    static final int ID = 1; // they are told apart by their tag
    private static final String COUNT = "sparrow.count", LINES = "sparrow.lines";
    private static final Pattern PLACE = Pattern.compile("[0-9a-fA-F-]{36}");

    private Notices() {}

    /** @param fromPage the open page asked for it. Otherwise it came from the server, and an open page tells people itself. */
    @SuppressWarnings("MissingPermission") // without it Android quietly shows nothing
    static void show(Context context, JSONObject n, boolean fromPage) {
        if (!fromPage && !n.optBoolean("test") && MainActivity.inFront) return;
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        addChannel(context);
        String tag = n.optString("tag", "sparrow"), title = n.optString("title", "Sparrow"), body = n.optString("body");
        String place = text(n, "place"), from = text(n, "from");
        // Several messages in one channel share a notification that shows the last few.
        int count = 1;
        List<String> lines = new ArrayList<>();
        if (place != null) for (StatusBarNotification on : manager.getActiveNotifications()) {
            if (!tag.equals(on.getTag())) continue;
            Bundle before = on.getNotification().extras;
            count += before.getInt(COUNT);
            if (before.getStringArrayList(LINES) != null) lines.addAll(before.getStringArrayList(LINES));
        }
        lines.add(from == null ? body : from + ": " + body);
        if (lines.size() > 4) lines = lines.subList(lines.size() - 4, lines.size());
        String words = count > 1 ? String.join("\n", lines) : body;

        Bundle kept = new Bundle();
        kept.putInt(COUNT, count);
        kept.putStringArrayList(LINES, new ArrayList<>(lines));
        JSONObject to = n.optJSONObject("to") != null ? n.optJSONObject("to") : n;
        Intent open = new Intent(context, MainActivity.class).setAction(Intent.ACTION_VIEW)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(MainActivity.EXTRA_TO, destination(to).toString());
        manager.notify(tag, ID, new Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(context.getColor(R.color.signal))
                .setContentTitle(count > 1 ? context.getResources().getQuantityString(R.plurals.new_messages, count, count, place) : title)
                .setContentText(count > 1 ? lines.get(lines.size() - 1) : body)
                .setStyle(new Notification.BigTextStyle().bigText(words))
                .setContentIntent(PendingIntent.getActivity(context, tag.hashCode(), open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE))
                .setCategory(Notification.CATEGORY_MESSAGE)
                .setAutoCancel(true)
                .addExtras(kept)
                .build());
    }

    private static String text(JSONObject from, String name) { return from.isNull(name) ? null : from.optString(name); }

    /** Only the parts of a notification that say where to go. */
    static JSONObject destination(JSONObject n) {
        JSONObject to = new JSONObject();
        try { for (String part : new String[] { "nestId", "channelId", "events", "reports", "requests" }) if (!n.isNull(part)) to.put(part, n.get(part)); }
        catch (JSONException ignored) { /* copied from one to the other */ }
        return to;
    }

    /** The same place as an address, for when Sparrow is not open yet. */
    static String query(String to) {
        try {
            JSONObject at = new JSONObject(to);
            String nest = at.optString("nestId"), channel = at.optString("channelId");
            if (!PLACE.matcher(nest).matches()) return "";
            String place = PLACE.matcher(channel).matches() ? channel : at.optBoolean("reports") ? "reports" : at.optBoolean("requests") ? "requests" : at.optBoolean("events") ? "events" : "";
            return "?open=" + nest + (place.isEmpty() ? "" : "." + place);
        } catch (JSONException e) { return ""; }
    }

    /** Adds the channel with Sparrow's sound, in place of the plain one the first builds used. */
    static void addChannel(Context context) {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        NotificationChannel old = manager.getNotificationChannel("general_channel_id");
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
        if (old != null) manager.deleteNotificationChannel("general_channel_id");
    }
}
