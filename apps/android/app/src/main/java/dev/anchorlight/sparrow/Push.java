package dev.anchorlight.sparrow;

import android.content.Context;
import android.annotation.SuppressLint;
import android.content.SharedPreferences;
import android.util.Log;

import androidx.annotation.NonNull;

import org.json.JSONException;
import org.json.JSONObject;
import org.unifiedpush.android.connector.FailedReason;
import org.unifiedpush.android.connector.PushService;
import org.unifiedpush.android.connector.UnifiedPush;
import org.unifiedpush.android.connector.data.PushEndpoint;
import org.unifiedpush.android.connector.data.PushMessage;

import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Notifications that arrive while Sparrow is closed. They come the same way as a
 * browser's: Google carries them, encrypted for this one phone, so it cannot read
 * them. The library does the encryption, and needs no Firebase account.
 */
@SuppressLint("ApplySharedPref")
public class Push extends PushService {
    interface Done { void done(JSONObject device, String problem); }

    /** The page that is waiting to hear this phone's address. */
    static volatile Done waiting;
    private static final String INSTANCE = "sparrow";

    // Always written at once, not a moment later: Android can close the app in between.
    static SharedPreferences saved(Context context) { return context.getSharedPreferences("push", MODE_PRIVATE); }

    static void turnOn(Context context, String key, String renew) {
        saved(context).edit().putString("renew", renew).commit();
        UnifiedPush.saveDistributor(context, context.getPackageName()); // the one inside this app
        UnifiedPush.register(context, INSTANCE, null, key);
    }

    static void turnOff(Context context) {
        saved(context).edit().clear().commit(); // first, so anything still on its way is not shown
        UnifiedPush.unregister(context, INSTANCE);
    }

    @Override public void onNewEndpoint(@NonNull PushEndpoint at, @NonNull String instance) {
        SharedPreferences saved = saved(this);
        String renew = saved.getString("renew", null);
        if (renew == null || at.getPubKeySet() == null || at.getTemporary()) return;
        String oldEndpoint = saved.getString("endpoint", null), oldAuth = saved.getString("auth", null);
        String endpoint = at.getUrl(), p256dh = at.getPubKeySet().getPubKey(), auth = at.getPubKeySet().getAuth();
        saved.edit().putString("endpoint", endpoint).putString("auth", auth).commit();
        try {
            JSONObject device = new JSONObject().put("endpoint", endpoint).put("p256dh", p256dh).put("auth", auth);
            Done page = waiting;
            if (page != null) { page.done(device, null); return; }
            // Google gave this phone a new address while Sparrow was closed. Pass it
            // on, or nothing would arrive until the next time it is opened.
            if (oldEndpoint == null || (oldEndpoint.equals(endpoint) && auth.equals(oldAuth))) return;
            device.put("oldEndpoint", oldEndpoint).put("oldAuth", oldAuth);
            new Thread(() -> send(renew, device.toString())).start();
        } catch (JSONException ignored) { /* only text goes in */ }
    }

    private static void send(String address, String json) {
        try {
            HttpURLConnection to = (HttpURLConnection) new URL(address).openConnection();
            to.setRequestMethod("POST");
            to.setRequestProperty("Content-Type", "application/json");
            to.setConnectTimeout(15_000);
            to.setReadTimeout(15_000);
            to.setDoOutput(true);
            to.getOutputStream().write(json.getBytes(StandardCharsets.UTF_8));
            to.getResponseCode();
            to.disconnect();
        } catch (IOException ignored) { /* put right the next time Sparrow is opened */ }
    }

    @Override public void onMessage(@NonNull PushMessage message, @NonNull String instance) {
        if (!message.getDecrypted()) { Log.w("Sparrow", "a notification could not be read"); return; }
        if (saved(this).getString("renew", null) == null) return; // turned off while it was on its way
        try { Notices.show(this, new JSONObject(new String(message.getContent(), StandardCharsets.UTF_8)), false); }
        catch (JSONException ignored) { /* not one of ours */ }
    }

    @Override public void onRegistrationFailed(@NonNull FailedReason reason, @NonNull String instance) {
        Done page = waiting;
        if (page != null) page.done(null, reason == FailedReason.ACTION_REQUIRED ? "no-play-services" : reason == FailedReason.NETWORK ? "offline" : "failed");
    }

    @Override public void onUnregistered(@NonNull String instance) { /* asked for, or put right at the next visit */ }
}
