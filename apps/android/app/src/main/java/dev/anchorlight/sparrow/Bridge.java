package dev.anchorlight.sparrow;

import android.Manifest;
import android.app.NotificationManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import android.widget.Toast;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Set;
import java.util.function.Consumer;

/**
 * What the page can ask the phone for: notifications, saving a file, copying.
 * The other half is apps/web/src/native.ts. Android only lets Sparrow's own
 * address use it, so a page from anywhere else could not.
 */
final class Bridge {
    private final MainActivity activity;
    private final NotificationManager manager;
    private JavaScriptReplyProxy page;
    private Consumer<Boolean> allowed;
    private String saving;
    private final ActivityResultLauncher<String> permission;
    private final ActivityResultLauncher<Intent> saver;

    Bridge(MainActivity activity, WebView web) {
        this.activity = activity;
        manager = activity.getSystemService(NotificationManager.class);
        permission = activity.registerForActivityResult(new ActivityResultContracts.RequestPermission(), (yes) -> {
            Consumer<Boolean> then = allowed;
            allowed = null;
            if (then != null) then.accept(yes);
        });
        saver = activity.registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), (result) -> {
            Uri place = result.getData() == null ? null : result.getData().getData();
            if (place != null && saving != null) {
                try (OutputStream out = activity.getContentResolver().openOutputStream(place, "wt")) {
                    out.write(saving.getBytes(StandardCharsets.UTF_8));
                    toast(R.string.saved);
                } catch (IOException | RuntimeException e) { toast(R.string.not_saved); }
            }
            saving = null;
        });
        // Missing only on phones whose web view is years out of date. There, the page says notifications are not available.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.addWebMessageListener(web, "sparrowApp", Set.of("https://" + MainActivity.HOST), (view, message, from, mainFrame, reply) -> {
                if (!mainFrame || message.getData() == null) return;
                try { handle(new JSONObject(message.getData()), reply); } catch (JSONException ignored) { /* not one of ours */ }
            });
        }
    }

    /** Another page is loading, so the one that was listening is gone. */
    void forget() { page = null; }
    void close() { page = null; Push.waiting = null; }

    /** Takes the open page to where a notification points. False when no page is ready. */
    boolean open(String to) {
        if (page == null) return false;
        try { page.postMessage(new JSONObject().put("open", new JSONObject(to)).toString()); return true; }
        catch (JSONException e) { return false; }
    }

    void toast(int text) { Toast.makeText(activity, text, Toast.LENGTH_LONG).show(); }

    private void handle(JSONObject ask, JavaScriptReplyProxy reply) throws JSONException {
        int id = ask.optInt("id");
        switch (ask.optString("do")) {
            case "hello" -> page = reply;
            case "colours" -> activity.setColours(Color.parseColor(ask.getString("background")), ask.optBoolean("light"));
            case "copy" -> {
                activity.getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("Sparrow", ask.optString("text")));
                answer(reply, id, new JSONObject(), null);
            }
            case "save" -> { save(ask.optString("name", "sparrow.txt"), ask.optString("mime", "text/plain"), ask.optString("text")); answer(reply, id, new JSONObject(), null); }
            case "push-on" -> askPermission((yes) -> {
                if (!yes || !manager.areNotificationsEnabled()) { answer(reply, id, null, "blocked"); return; }
                turnOn(ask.optString("key"), ask.optString("renew"), reply, id);
            });
            case "push-off" -> { Push.turnOff(activity); manager.cancelAll(); answer(reply, id, new JSONObject(), null); }
            case "notice" -> Notices.show(activity, ask.getJSONObject("notice"), true);
            case "clear" -> manager.cancel(ask.optString("tag"), Notices.ID);
            default -> { /* a newer page may ask for things this version cannot do */ }
        }
    }

    private void askPermission(Consumer<Boolean> then) {
        if (Build.VERSION.SDK_INT < 33 || activity.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) { then.accept(true); return; }
        if (allowed != null) allowed.accept(false);
        allowed = then;
        permission.launch(Manifest.permission.POST_NOTIFICATIONS);
    }

    private void turnOn(String key, String renew, JavaScriptReplyProxy reply, int id) {
        Handler clock = new Handler(Looper.getMainLooper());
        boolean[] done = { false };
        Push.waiting = (device, problem) -> clock.post(() -> {
            if (done[0]) return;
            done[0] = true;
            Push.waiting = null;
            answer(reply, id, device, problem);
        });
        clock.postDelayed(() -> { if (!done[0]) { done[0] = true; Push.waiting = null; answer(reply, id, null, "slow"); } }, 25_000);
        try { Push.turnOn(activity, key, renew); }
        catch (RuntimeException e) { Push.waiting.done(null, "failed"); }
    }

    private static void answer(JavaScriptReplyProxy reply, int id, JSONObject value, String problem) {
        try { reply.postMessage(new JSONObject().put("id", id).put("value", value).put("problem", problem).toString()); }
        catch (JSONException | IllegalStateException ignored) { /* the page has gone */ }
    }

    // A calendar event opens in the phone's calendar. Anything else is saved where the person chooses.
    private void save(String name, String mime, String text) {
        String safe = name.replaceAll("[^A-Za-z0-9._ -]", "_");
        if (mime.startsWith("text/calendar")) {
            try {
                File dir = new File(activity.getCacheDir(), "shared");
                dir.mkdirs();
                File file = new File(dir, safe);
                Files.write(file.toPath(), text.getBytes(StandardCharsets.UTF_8));
                Uri link = FileProvider.getUriForFile(activity, activity.getPackageName() + ".files", file);
                activity.startActivity(new Intent(Intent.ACTION_VIEW).setDataAndType(link, "text/calendar").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION));
                return;
            } catch (IOException | ActivityNotFoundException e) { /* no calendar app: save it instead */ }
        }
        saving = text;
        try { saver.launch(new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType(mime.split(";")[0]).putExtra(Intent.EXTRA_TITLE, safe)); }
        catch (ActivityNotFoundException e) { saving = null; toast(R.string.not_saved); }
    }
}
