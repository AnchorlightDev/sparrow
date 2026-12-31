package dev.anchorlight.sparrow;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.activity.ComponentActivity;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;

import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Shows Sparrow full screen in the app itself. Everything people see comes from apps/web. */
public class MainActivity extends ComponentActivity {
    static final String HOST = "app.sparrowapp.au";
    static final String HOME = "https://" + HOST + "/";
    // Where a tapped notification leads.
    static final String EXTRA_TO = "to";
    private static final Set<String> OUTSIDE = Set.of("https", "http", "mailto", "tel", "webcal", "geo");

    /** Whether Sparrow is in front of the person. Then the page tells them about new messages itself. */
    static volatile boolean inFront;

    private FrameLayout root;
    private WebView web;
    private Bridge bridge;
    private View cover;
    private View offline;
    private View fullScreen;
    private WebChromeClient.CustomViewCallback endFullScreen;
    private boolean failed;
    private final Runnable again = () -> { if (failed) web.reload(); };

    private ValueCallback<Uri[]> picking;
    private Uri photo;
    private final ActivityResultLauncher<Intent> picker =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), (result) -> {
                ValueCallback<Uri[]> done = picking;
                picking = null;
                if (done != null) done.onReceiveValue(result.getResultCode() == RESULT_OK ? chosen(result.getData()) : null);
            });

    @Override
    @SuppressLint("SetJavaScriptEnabled") // Sparrow is made of it, and nothing but Sparrow is shown here
    protected void onCreate(Bundle saved) {
        EdgeToEdge.enable(this);
        super.onCreate(saved);
        setContentView(R.layout.main);
        root = findViewById(R.id.root);
        cover = findViewById(R.id.cover);
        offline = findViewById(R.id.offline);
        findViewById(R.id.retry).setOnClickListener((v) -> web.reload());
        // Keeps the page clear of the clock, the buttons along the bottom and the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(root, (v, insets) -> {
            Insets edge = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            if (fullScreen != null) edge = Insets.NONE;
            v.setPadding(edge.left, edge.top, edge.right, edge.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        web = findViewById(R.id.web);
        web.setBackgroundColor(Color.TRANSPARENT);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " SparrowApp/android");
        web.setWebViewClient(new Pages());
        web.setWebChromeClient(new Extras());
        bridge = new Bridge(this, web);

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override public void handleOnBackPressed() {
                if (fullScreen != null) leaveFullScreen();
                else if (web.canGoBack() && offline.getVisibility() != View.VISIBLE) web.goBack();
                else moveTaskToBack(true);
            }
        });
        Notices.addChannel(this);
        web.loadUrl(address(getIntent()));
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String to = intent.getStringExtra(EXTRA_TO);
        if (to != null && bridge.open(to)) return;
        if (to == null && intent.getData() == null) return; // the icon was tapped: carry on where they were
        // In place of this page, so going back does not load it all over again.
        web.evaluateJavascript("location.replace(" + JSONObject.quote(address(intent)) + ")", null);
    }

    @Override protected void onResume() { super.onResume(); inFront = true; }
    @Override protected void onPause() { inFront = false; super.onPause(); }
    @Override protected void onDestroy() {
        root.removeCallbacks(again);
        bridge.close();
        root.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    /** The page an intent asks for. Only ever one of Sparrow's own. */
    static String address(Intent intent) {
        String to = intent.getStringExtra(EXTRA_TO);
        if (to != null) return HOME + Notices.query(to);
        Uri link = intent.getData();
        return link != null && ours(link) ? link.toString() : HOME;
    }

    static boolean ours(Uri link) {
        return "https".equals(link.getScheme()) && HOST.equals(link.getHost()) && link.getPort() == -1 && link.getUserInfo() == null;
    }

    /** Colours the edges to match the page, and keeps the clock readable on them. */
    void setColours(int background, boolean light) {
        root.setBackgroundColor(background);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), root);
        bars.setAppearanceLightStatusBars(light);
        bars.setAppearanceLightNavigationBars(light);
    }

    void openOutside(Uri link) {
        if (link.getScheme() == null || !OUTSIDE.contains(link.getScheme())) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, link).addCategory(Intent.CATEGORY_BROWSABLE)); }
        catch (ActivityNotFoundException e) { bridge.toast(R.string.no_app); }
    }

    private final class Pages extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (ours(request.getUrl())) return false;
            openOutside(request.getUrl());
            return true;
        }
        @Override public void onPageStarted(WebView view, String url, Bitmap icon) { failed = false; bridge.forget(); }
        @Override public void onPageCommitVisible(WebView view, String url) {
            if (!failed) { cover.setVisibility(View.GONE); offline.setVisibility(View.GONE); }
        }
        // Rare: once opened, Sparrow keeps a copy of itself and can say it is offline in its own words.
        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (!request.isForMainFrame()) return;
            failed = true;
            offline.setVisibility(View.VISIBLE);
            // Keeps trying, so it comes back by itself once the phone is online.
            root.removeCallbacks(again);
            root.postDelayed(again, 4000);
        }
        // Android closes pages when it runs short of memory. Start again, instead of stopping the app.
        @Override public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            recreate();
            return true;
        }
    }

    private final class Extras extends WebChromeClient {
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> done, FileChooserParams wanted) {
            if (picking != null) picking.onReceiveValue(null);
            picking = done;
            try { picker.launch(chooser(wanted)); }
            catch (ActivityNotFoundException e) { picking = null; done.onReceiveValue(null); bridge.toast(R.string.no_app); }
            return true;
        }
        @Override public void onShowCustomView(View view, CustomViewCallback callback) {
            if (fullScreen != null) { callback.onCustomViewHidden(); return; }
            fullScreen = view;
            endFullScreen = callback;
            view.setBackgroundColor(Color.BLACK);
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            showBars(false);
        }
        @Override public void onHideCustomView() { leaveFullScreen(); }
    }

    private void leaveFullScreen() {
        if (fullScreen == null) return;
        root.removeView(fullScreen);
        fullScreen = null;
        endFullScreen.onCustomViewHidden();
        showBars(true);
    }
    private void showBars(boolean on) {
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), root);
        bars.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        if (on) bars.show(WindowInsetsCompat.Type.systemBars()); else bars.hide(WindowInsetsCompat.Type.systemBars());
        ViewCompat.requestApplyInsets(root);
    }

    /** Files to choose from, and the camera where a picture would do. */
    private Intent chooser(WebChromeClient.FileChooserParams wanted) {
        List<String> types = new ArrayList<>();
        for (String list : wanted.getAcceptTypes()) for (String type : list.split(",")) if (type.contains("/")) types.add(type.trim());
        Intent files = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                .setType(types.size() == 1 ? types.get(0) : "*/*")
                .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, wanted.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
        if (types.size() > 1) files.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        Intent both = Intent.createChooser(files, null);
        photo = null;
        if (types.isEmpty() || types.stream().anyMatch((t) -> t.startsWith("image/"))) {
            File dir = new File(getCacheDir(), "photos");
            dir.mkdirs();
            photo = FileProvider.getUriForFile(this, getPackageName() + ".files", new File(dir, "photo-" + System.currentTimeMillis() + ".jpg"));
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, photo)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            camera.setClipData(ClipData.newRawUri(null, photo)); // carries the permission above
            both.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { camera });
        }
        return both;
    }
    private Uri[] chosen(Intent data) {
        ClipData many = data == null ? null : data.getClipData();
        if (many != null && many.getItemCount() > 0) {
            Uri[] all = new Uri[many.getItemCount()];
            for (int i = 0; i < all.length; i++) all[i] = many.getItemAt(i).getUri();
            return all;
        }
        if (data != null && data.getData() != null) return new Uri[] { data.getData() };
        return photo == null ? null : new Uri[] { photo }; // the camera gives nothing back: the picture is where we asked
    }
}
