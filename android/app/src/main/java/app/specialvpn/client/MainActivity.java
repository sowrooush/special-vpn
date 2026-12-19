package app.specialvpn.client;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.net.VpnService;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import libv2ray.Libv2ray;

/** Shows the shared interface in a WebView and answers its requests. */
public final class MainActivity extends Activity implements TunnelService.Listener {
    static final String ORIGIN = "https://app.specialvpn.invalid";
    private static final String TEST_URL = "http://cp.cloudflare.com/generate_204";
    private static final String TAG = "SpecialVPN";
    private static final int ASK_VPN = 1;
    private static final int ASK_FILE = 2;
    private static final int ASK_CAMERA = 3;
    private static final int ASK_NOTIFY = 4;

    private final ExecutorService work = Executors.newCachedThreadPool();
    private WebView web;
    private ValueCallback<Uri[]> fileReply;
    private PermissionRequest cameraRequest;
    /** Call waiting for Android's VPN permission dialog, or 0. */
    private int vpnCall;
    private long vpnAsked;
    /** Call waiting for the notification question, or 0. */
    private int notifyCall;

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        boolean debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debug); // lets tests/android.mjs drive the page
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#F3F7F7"));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        web.addJavascriptInterface(new Bridge(), "android");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());
        setContentView(web);

        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else web.setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        web.setOnApplyWindowInsetsListener((v, insets) -> {
            applyInsets(insets);
            return insets.consumeSystemWindowInsets();
        });
        TunnelService.listener = this;
        web.loadUrl(ORIGIN + "/index.html");
    }

    @Override
    protected void onDestroy() {
        if (TunnelService.listener == this) TunnelService.listener = null;
        work.shutdownNow();
        web.destroy();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.__back ? window.__back() : false", handled -> {
            if (!"true".equals(handled)) moveTaskToBack(true);
        });
    }

    /** The page draws behind the system bars, so it has to know how much of it they cover. */
    private void applyInsets(WindowInsets insets) {
        int top;
        int bottom;
        if (Build.VERSION.SDK_INT >= 30) {
            android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            top = bars.top;
            bottom = Math.max(bars.bottom, insets.getInsets(WindowInsets.Type.ime()).bottom);
        } else {
            top = insets.getSystemWindowInsetTop();
            bottom = insets.getSystemWindowInsetBottom();
        }
        float d = getResources().getDisplayMetrics().density;
        js(String.format(Locale.US, "document.documentElement.style.setProperty('--top','%.1fpx');document.documentElement.style.setProperty('--bottom','%.1fpx')",
                top / d, bottom / d));
    }

    // ---- page -------------------------------------------------------------------

    private final class Client extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true; // the interface never leaves its own page
        }

        @Override
        public void onPageFinished(WebView v, String url) {
            WindowInsets i = web.getRootWindowInsets();
            if (i != null) applyInsets(i);
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (!u.toString().startsWith(ORIGIN + "/")) return null;
            String path = u.getPath() == null ? "" : u.getPath().substring(1);
            try {
                if (path.startsWith("icon/")) return new WebResourceResponse("image/png", null, new ByteArrayInputStream(Apps.icon(MainActivity.this, path.substring(5))));
                if (path.contains("..")) throw new IOException("bad path");
                return new WebResourceResponse(type(path), "utf-8", getAssets().open("ui/" + path));
            } catch (IOException | PackageManager.NameNotFoundException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new ByteArrayInputStream(new byte[0]));
            }
        }

        private String type(String path) {
            if (path.endsWith(".html")) return "text/html";
            if (path.endsWith(".js")) return "text/javascript";
            if (path.endsWith(".css")) return "text/css";
            if (path.endsWith(".woff2")) return "font/woff2";
            return "application/octet-stream";
        }
    }

    private final class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(PermissionRequest r) {
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    r.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    cameraRequest = r;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, ASK_CAMERA);
                }
            });
        }

        @Override
        public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> reply, FileChooserParams params) {
            if (fileReply != null) fileReply.onReceiveValue(null);
            fileReply = reply;
            try {
                startActivityForResult(params.createIntent(), ASK_FILE);
                return true;
            } catch (ActivityNotFoundException e) {
                fileReply = null;
                return false;
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == ASK_NOTIFY && notifyCall != 0) {
            int call = notifyCall;
            notifyCall = 0;
            askVpn(call); // whatever the answer was: the VPN works without notifications
            return;
        }
        if (code != ASK_CAMERA || cameraRequest == null) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) cameraRequest.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
        else cameraRequest.deny();
        cameraRequest = null;
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == ASK_FILE && fileReply != null) {
            fileReply.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(result, data));
            fileReply = null;
        }
        if (code == ASK_VPN && vpnCall != 0) {
            int call = vpnCall;
            vpnCall = 0;
            if (result == RESULT_OK) launchTunnel(call);
            // Nobody answers this fast: Android refused by itself, as it does while another VPN is "always on".
            else reply(call, null, SystemClock.elapsedRealtime() - vpnAsked < 700 ? "vpn-blocked" : "vpn-denied");
        }
    }

    private void js(String code) {
        runOnUiThread(() -> web.evaluateJavascript(code, null));
    }

    private void reply(int id, Object value, String error) {
        js("__reply(" + id + "," + literal(value) + "," + literal(error) + ")");
    }

    private static String literal(Object v) {
        if (v == null) return "null";
        return v instanceof String ? JSONObject.quote((String) v) : v.toString();
    }

    private void event(String name, Object data) {
        js("window.__event&&__event('" + name + "'," + literal(data) + ")");
    }

    // ---- tunnel events --------------------------------------------------------------

    private static JSONObject status(String error) {
        try {
            JSONObject o = new JSONObject().put("running", TunnelService.running).put("blocked", TunnelService.blocked);
            o.putOpt("lockdown", TunnelService.lockdown());
            if (TunnelService.running) o.put("serverId", TunnelService.serverId).put("since", TunnelService.since);
            if (error != null) o.put("error", error);
            return o;
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public void onStatus(boolean running, String error) {
        event("status", status(error));
    }

    @Override
    public void onTraffic(JSONObject traffic) {
        event("traffic", traffic);
    }

    @Override
    public void onLog(JSONArray lines) {
        event("log", lines);
    }

    // ---- requests from the page --------------------------------------------------------

    private void launchTunnel(int id) {
        startForegroundService(new Intent(this, TunnelService.class));
        reply(id, null, null);
    }

    private final class Bridge {
        @JavascriptInterface
        public void call(int id, String name, String json) {
            work.execute(() -> {
                try {
                    JSONArray a = new JSONArray(json);
                    if (name.equals("start")) start(id, a.getJSONObject(0));
                    else reply(id, handle(name, a), null);
                } catch (Exception e) {
                    Log.w(TAG, name, e);
                    reply(id, null, e.getMessage() == null ? "failed" : e.getMessage());
                }
            });
        }
    }

    private File stateFile() {
        return new File(getFilesDir(), "state.json");
    }

    private void start(int id, JSONObject req) throws Exception {
        JSONObject server = req.getJSONObject("server");
        Files.write(TunnelService.requestFile(this), new JSONObject()
                .put("serverId", server.getString("id"))
                .put("serverName", server.getString("name"))
                .put("config", req.getJSONObject("config"))
                .put("excludedApps", req.optJSONArray("excludedApps"))
                .put("excludeIranApps", req.optBoolean("excludeIranApps"))
                .put("killSwitch", req.optBoolean("killSwitch"))
                .toString());
        runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                // One question at a time: Android cancels the VPN dialog as soon as another one covers it.
                notifyCall = id;
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, ASK_NOTIFY);
            } else {
                askVpn(id);
            }
        });
    }

    private void askVpn(int id) {
        Intent ask = VpnService.prepare(this);
        if (ask == null) {
            launchTunnel(id);
            return;
        }
        vpnCall = id;
        vpnAsked = SystemClock.elapsedRealtime();
        startActivityForResult(ask, ASK_VPN);
    }

    private Object handle(String name, JSONArray a) throws Exception {
        switch (name) {
            case "load":
                return stateFile().exists() ? Files.read(stateFile()) : null;
            case "save":
                synchronized (this) {
                    Files.write(stateFile(), a.getString(0));
                }
                return null;
            case "stop":
                if (TunnelService.alive()) startService(new Intent(this, TunnelService.class).setAction(TunnelService.STOP));
                return null;
            case "setKillSwitch": {
                boolean on = a.getBoolean(0);
                // The tile and "always-on VPN" start from this file without the interface.
                File f = TunnelService.requestFile(this);
                if (f.exists()) Files.write(f, new JSONObject(Files.read(f)).put("killSwitch", on).toString());
                if (TunnelService.alive()) startService(new Intent(this, TunnelService.class).setAction(TunnelService.KILL_SWITCH).putExtra("on", on));
                return null;
            }
            case "openVpnSettings":
                startActivity(new Intent(Settings.ACTION_VPN_SETTINGS));
                return null;
            case "status":
                return status(null);
            case "ping":
                ping(a.getJSONArray(0));
                return null;
            case "check": {
                long ms = TunnelService.check(TEST_URL);
                return ms < 0 ? null : ms;
            }
            case "fetchSub":
                return fetchSub(a.getString(0));
            case "readClipboard":
                return onUi(() -> {
                    ClipData c = getSystemService(ClipboardManager.class).getPrimaryClip();
                    return c == null || c.getItemCount() == 0 ? "" : c.getItemAt(0).coerceToText(this).toString();
                });
            case "writeClipboard": {
                String text = a.getString(0);
                return onUi(() -> {
                    getSystemService(ClipboardManager.class).setPrimaryClip(ClipData.newPlainText("", text));
                    return null;
                });
            }
            case "listApps":
                return Apps.list(this);
            default:
                throw new IllegalArgumentException("unknown call " + name);
        }
    }

    private <T> T onUi(java.util.concurrent.Callable<T> c) throws Exception {
        java.util.concurrent.FutureTask<T> t = new java.util.concurrent.FutureTask<>(c);
        runOnUiThread(t);
        return t.get();
    }

    private void ping(JSONArray servers) throws Exception {
        Core.prepare(this);
        ExecutorService pool = Executors.newFixedThreadPool(8);
        Future<?>[] all = new Future<?>[servers.length()];
        for (int i = 0; i < all.length; i++) {
            JSONObject s = servers.getJSONObject(i);
            all[i] = pool.submit(() -> {
                Object ms = JSONObject.NULL;
                try {
                    JSONObject out = new JSONObject(s.getJSONObject("outbound").toString()).put("tag", "proxy");
                    String config = new JSONObject()
                            .put("log", new JSONObject().put("loglevel", "none").put("access", "none"))
                            .put("outbounds", new JSONArray().put(out))
                            .toString();
                    long v = Libv2ray.measureOutboundDelay(config, TEST_URL);
                    if (v > 0) ms = v;
                } catch (Exception e) {
                    Log.i(TAG, "no answer: " + e.getMessage());
                }
                try {
                    event("ping", new JSONObject().put("id", s.getString("id")).put("ms", ms));
                } catch (JSONException e) {
                    throw new IllegalStateException(e);
                }
            });
        }
        for (Future<?> f : all) f.get();
        pool.shutdown();
    }

    private static JSONObject fetchSub(String url) throws Exception {
        for (int hop = 0; hop < 6; hop++) {
            if (!url.matches("(?i)https?://.+")) throw new IOException("bad-url");
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(15000);
            c.setReadTimeout(25000);
            c.setUseCaches(false);
            // Followed by hand: Java does not follow redirects between http and https.
            c.setInstanceFollowRedirects(false);
            c.setRequestProperty("User-Agent", "SpecialVPN/1.1.0");
            try {
                int code = c.getResponseCode();
                if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                    url = new URL(new URL(url), c.getHeaderField("Location")).toString();
                    continue;
                }
                if (code != 200) throw new IOException("http-" + code);
                String body = new String(Files.readAll(c.getInputStream(), 8_000_000), StandardCharsets.UTF_8);
                return new JSONObject()
                        .put("body", body)
                        .put("userInfo", c.getHeaderField("subscription-userinfo"))
                        .put("title", c.getHeaderField("profile-title"));
            } finally {
                c.disconnect();
            }
        }
        throw new IOException("http-310");
    }
}
