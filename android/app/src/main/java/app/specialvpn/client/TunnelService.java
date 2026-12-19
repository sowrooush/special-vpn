package app.specialvpn.client;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.VpnService;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.service.quicksettings.TileService;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import libv2ray.CoreCallbackHandler;
import libv2ray.CoreController;
import libv2ray.Libv2ray;

/** Owns the VPN interface and the core. Everything that changes them runs on one thread, in order. */
public final class TunnelService extends VpnService {
    private static final String TAG = "SpecialVPN";
    private static final String CHANNEL = "tunnel";
    static final String STOP = "app.specialvpn.client.STOP";
    /** Carries a changed kill-switch setting in the extra "on". */
    static final String KILL_SWITCH = "app.specialvpn.client.KILL_SWITCH";

    /** What the interface and the tile may ask about the running tunnel. */
    interface Listener {
        void onStatus(boolean running, String error);

        void onTraffic(JSONObject traffic);

        void onLog(JSONArray lines);
    }

    static volatile Listener listener;
    static volatile boolean running;
    /** The interface is up without a core behind it: the kill switch keeps the phone offline. */
    static volatile boolean blocked;
    static volatile String serverId;
    static volatile long since;
    private static volatile TunnelService current;

    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private ParcelFileDescriptor tun;
    private CoreController core;
    private volatile Thread monitor;
    private ConnectivityManager.NetworkCallback networkWatch;
    private JSONObject request;
    private List<String> dns = new ArrayList<>();

    static File requestFile(Context c) {
        return new File(c.getFilesDir(), "tunnel.json");
    }

    /** True from the first moment of connecting, unlike {@link #running}. */
    static boolean alive() {
        return current != null;
    }

    /** Whether Android itself blocks connections outside this VPN, or null when unknown. */
    static Boolean lockdown() {
        TunnelService s = current;
        return s == null || Build.VERSION.SDK_INT < 29 ? null : s.isLockdownEnabled();
    }

    /** Round trip through the running tunnel in ms, or -1. */
    static long check(String url) {
        TunnelService s = current;
        CoreController c = s == null ? null : s.core;
        if (c == null) return -1;
        try {
            return c.measureDelay(url);
        } catch (Exception e) {
            return -1;
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        current = this;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && STOP.equals(intent.getAction())) {
            work.execute(() -> {
                if (killSwitch()) hold(null);
                else shutDown(null);
            });
            return START_STICKY;
        }
        if (intent != null && KILL_SWITCH.equals(intent.getAction())) {
            boolean on = intent.getBooleanExtra("on", false);
            work.execute(() -> {
                try {
                    if (request != null) request.put("killSwitch", on);
                } catch (JSONException e) {
                    throw new IllegalStateException(e);
                }
                if (!on && blocked) shutDown(null);
            });
            return START_STICKY;
        }
        // Also reached without the app: "always-on VPN" and a restart by the system reuse the last request.
        showNotification();
        boolean restarted = intent == null;
        work.execute(() -> startTunnel(restarted));
        return START_STICKY;
    }

    @Override
    public void onRevoke() {
        // Another VPN took over, or the user ended this one in the system settings. Nothing can be held any more.
        work.execute(() -> shutDown(killSwitch() ? "vpn-revoked" : null));
    }

    @Override
    public void onDestroy() {
        current = null;
        work.execute(() -> {
            closeAll();
            work.shutdown();
        });
        super.onDestroy();
    }

    // ---- start and stop ------------------------------------------------------

    private void startTunnel(boolean restarted) {
        try {
            stopWork();
            request = new JSONObject(Files.read(requestFile(this)));
            if (restarted && request.optBoolean("held")) {
                hold(null); // the user had disconnected; Android only brought the service back
                return;
            }
            setHeld(false);
            Core.prepare(this);
            dns = systemDns(getSystemService(ConnectivityManager.class));
            // The old interface closes only once the new one has replaced it, so nothing slips out in between.
            ParcelFileDescriptor next = openTun();
            if (next == null) {
                shutDown("vpn-failed");
                return;
            }
            closeTun();
            tun = next;
            startCore();
            blocked = false;
            serverId = request.optString("serverId");
            since = System.currentTimeMillis();
            running = true;
            showNotification();
            watchNetwork();
            startMonitor();
            report(null);
        } catch (IOException | JSONException e) {
            Log.e(TAG, "no usable request", e);
            fail("core-failed");
        } catch (Exception e) {
            Log.e(TAG, "start failed", e);
            fail("core-failed");
        }
    }

    private ParcelFileDescriptor openTun() throws JSONException {
        Builder b = new Builder()
                .setSession(getString(R.string.app_name))
                .setMtu(1500)
                .addAddress("10.77.0.1", 30)
                .addAddress("fd77::1", 126)
                .addRoute("0.0.0.0", 0)
                // IPv6 goes in as well; otherwise it would leave beside the VPN.
                .addRoute("::", 0)
                .addDnsServer("10.77.0.2")
                .setConfigureIntent(openApp());
        if (Build.VERSION.SDK_INT >= 29) b.setMetered(false);

        List<String> outside = new ArrayList<>();
        outside.add(getPackageName()); // the core's own connections
        JSONArray chosen = request.optJSONArray("excludedApps");
        for (int i = 0; chosen != null && i < chosen.length(); i++) outside.add(chosen.getString(i));
        if (request.optBoolean("excludeIranApps")) outside.addAll(Apps.iranian(this));
        for (String id : outside) {
            try {
                b.addDisallowedApplication(id);
            } catch (PackageManager.NameNotFoundException e) {
                // Uninstalled since it was chosen.
            }
        }
        return b.establish();
    }

    private void startCore() throws Exception {
        File log = accessLog();
        File dir = log.getParentFile();
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no run dir");
        Files.write(log, "");

        JSONObject config = new JSONObject(request.getJSONObject("config").toString());
        config.getJSONObject("log").put("access", log.getPath());
        fillDns(config);

        CoreController c = Libv2ray.newCoreController(new CoreCallbackHandler() {
            @Override
            public long startup() {
                return 0;
            }

            @Override
            public long shutdown() {
                return 0;
            }

            @Override
            public long onEmitStatus(long code, String message) {
                return 0;
            }
        });
        c.startLoop(config.toString(), tun.getFd());
        core = c;
    }

    /** The interface cannot know the phone's DNS servers, so it leaves a marker for them. */
    private void fillDns(JSONObject config) throws JSONException {
        JSONObject section = config.getJSONObject("dns");
        JSONArray from = section.getJSONArray("servers");
        JSONArray to = new JSONArray();
        for (int i = 0; i < from.length(); i++) {
            JSONObject server = from.getJSONObject(i);
            if (!"@dns@".equals(server.optString("address"))) {
                to.put(server);
                continue;
            }
            for (String address : dns) to.put(new JSONObject(server.toString()).put("address", address));
        }
        section.put("servers", to);
    }

    static List<String> systemDns(ConnectivityManager cm) {
        Network n = cm.getActiveNetwork();
        if (n == null || isVpn(cm, n)) {
            // Another VPN is still up; its DNS servers are gone as soon as ours replaces it.
            n = null;
            for (Network other : cm.getAllNetworks()) {
                NetworkCapabilities c = cm.getNetworkCapabilities(other);
                if (c != null && c.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && !isVpn(cm, other)) n = other;
            }
        }
        return dnsOf(n == null ? null : cm.getLinkProperties(n));
    }

    private static boolean isVpn(ConnectivityManager cm, Network n) {
        NetworkCapabilities c = cm.getNetworkCapabilities(n);
        return c != null && c.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
    }

    private static List<String> dnsOf(LinkProperties p) {
        List<String> out = new ArrayList<>();
        if (p != null) {
            for (InetAddress a : p.getDnsServers()) {
                // The tunnel's own address shows up here while another VPN is still closing.
                if (a instanceof Inet4Address && !a.getHostAddress().startsWith("10.77.0.")) out.add(a.getHostAddress());
            }
        }
        if (out.size() > 2) out = new ArrayList<>(out.subList(0, 2));
        if (!out.contains("8.8.8.8")) out.add("8.8.8.8");
        return out;
    }

    private void stopWork() {
        Thread m = monitor;
        monitor = null;
        if (m != null) m.interrupt();
        if (networkWatch != null) {
            getSystemService(ConnectivityManager.class).unregisterNetworkCallback(networkWatch);
            networkWatch = null;
        }
        stopCore();
        running = false;
        serverId = null;
        // The list of visited sites must not outlive the connection.
        accessLog().delete();
    }

    private void closeTun() {
        if (tun == null) return;
        try {
            tun.close();
        } catch (IOException e) {
            Log.w(TAG, "tun close", e);
        }
        tun = null;
    }

    private void closeAll() {
        stopWork();
        closeTun();
        blocked = false;
    }

    // ---- kill switch -----------------------------------------------------------

    private boolean killSwitch() {
        return request != null && request.optBoolean("killSwitch");
    }

    private void fail(String error) {
        if (killSwitch()) hold(error);
        else shutDown(error);
    }

    /** Keeps the interface without a core: everything the phone sends goes in and nothing comes out. */
    private void hold(String error) {
        stopWork();
        try {
            if (tun == null) tun = openTun();
            if (error == null) setHeld(true);
        } catch (Exception e) {
            Log.e(TAG, "cannot hold", e);
        }
        if (tun == null) {
            shutDown(error == null ? "vpn-failed" : error);
            return;
        }
        blocked = true;
        showNotification();
        report(error);
    }

    /** Remembered on disk, because Android may restart the service after killing it. */
    private void setHeld(boolean held) throws IOException, JSONException {
        if (request.optBoolean("held") == held) return;
        request.put("held", held);
        Files.write(requestFile(this), request.toString());
    }

    private void stopCore() {
        CoreController c = core;
        core = null;
        if (c == null) return;
        try {
            c.stopLoop();
        } catch (Exception e) {
            Log.w(TAG, "core stop", e);
        }
    }

    private void shutDown(String error) {
        closeAll();
        report(error);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void report(String error) {
        Listener l = listener;
        if (l != null) l.onStatus(running, error);
        TileService.requestListeningState(this, new ComponentName(this, Tile.class));
    }

    // ---- while running ---------------------------------------------------------

    /** Wi-Fi and mobile data have different DNS servers, so a switch restarts the core inside the same interface. */
    private void watchNetwork() {
        networkWatch = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties p) {
                // Right after connecting, Android may still report the tunnel itself here.
                if (isVpn(getSystemService(ConnectivityManager.class), network) || p.getDnsServers().isEmpty()) return;
                List<String> now = dnsOf(p);
                if (work.isShutdown()) return;
                work.execute(() -> {
                    if (!running || new HashSet<>(now).equals(new HashSet<>(dns))) return;
                    Log.i(TAG, "DNS servers changed, restarting the core");
                    dns = now;
                    stopCore();
                    try {
                        startCore();
                    } catch (Exception e) {
                        Log.e(TAG, "restart failed", e);
                        fail("core-lost");
                    }
                });
            }
        };
        // This app is outside its own VPN, so its default network is the real one.
        getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(networkWatch);
    }

    private File accessLog() {
        return new File(new File(getFilesDir(), "run"), "access.log");
    }

    private void startMonitor() {
        Thread t = new Thread(() -> {
            // tag -> {up, down} since connecting
            long[][] total = new long[2][2];
            long at = System.nanoTime();
            long offset = 0;
            while (monitor == Thread.currentThread()) {
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException e) {
                    return;
                }
                CoreController c = core;
                if (c == null) continue;
                long now = System.nanoTime();
                double seconds = (now - at) / 1e9;
                at = now;
                long[][] step = new long[2][2];
                // "tag,direction,value;" for every counter, reset by the call itself
                for (String item : c.queryAllOutboundTrafficStats().split(";")) {
                    String[] f = item.split(",");
                    if (f.length != 3) continue;
                    int tag = f[0].equals("proxy") ? 0 : f[0].equals("direct") ? 1 : -1;
                    if (tag < 0) continue;
                    step[tag][f[1].equals("uplink") ? 0 : 1] += Long.parseLong(f[2]);
                }
                for (int i = 0; i < 2; i++) for (int k = 0; k < 2; k++) total[i][k] += step[i][k];
                Listener l = listener;
                offset = tail(offset, l);
                if (l == null) continue;
                try {
                    l.onTraffic(new JSONObject()
                            .put("proxy", rate(step[0], total[0], seconds))
                            .put("direct", rate(step[1], total[1], seconds)));
                } catch (JSONException e) {
                    Log.w(TAG, "traffic", e);
                }
            }
        }, "monitor");
        monitor = t;
        t.start();
    }

    private static JSONObject rate(long[] step, long[] total, double seconds) throws JSONException {
        return new JSONObject()
                .put("up", step[0] / seconds)
                .put("down", step[1] / seconds)
                .put("total", total[0] + total[1]);
    }

    /** Passes on new access-log lines and keeps the file small. Returns the new read position. */
    private long tail(long offset, Listener l) {
        try (RandomAccessFile f = new RandomAccessFile(accessLog(), "rw")) {
            long length = f.length();
            if (length < offset) offset = 0; // the core was restarted
            // Without a window the lines wait in the file, so a reopened window still learns the sites' names.
            if (length > offset && l != null) {
                long from = Math.max(offset, length - 262144);
                byte[] b = new byte[(int) (length - from)];
                f.seek(from);
                f.readFully(b);
                JSONArray lines = new JSONArray();
                for (String line : new String(b, StandardCharsets.UTF_8).split("\n")) if (!line.isEmpty()) lines.put(line);
                l.onLog(lines);
            }
            if (length > 1_000_000) {
                f.setLength(0);
                return 0;
            }
            return l == null ? offset : length;
        } catch (IOException e) {
            return 0;
        }
    }

    // ---- notification -------------------------------------------------------------

    private PendingIntent openApp() {
        return PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    }

    private void showNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        NotificationChannel ch = new NotificationChannel(CHANNEL, "وضعیت اتصال", NotificationManager.IMPORTANCE_LOW);
        ch.setShowBadge(false);
        nm.createNotificationChannel(ch);

        PendingIntent act = blocked
                ? PendingIntent.getForegroundService(this, 3, new Intent(this, TunnelService.class), PendingIntent.FLAG_IMMUTABLE)
                : PendingIntent.getService(this, 1, new Intent(this, TunnelService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        String name = request == null ? "" : request.optString("serverName");
        Notification n = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(running ? "وصل است" : blocked ? "کیل سوییچ اینترنت را بسته است" : "در حال اتصال")
                .setContentText(name)
                .setContentIntent(openApp())
                .setColor(0xFF0A6662)
                .setOngoing(true)
                .setShowWhen(running)
                .setWhen(since)
                .setUsesChronometer(running)
                .addAction(new Notification.Action.Builder(null, blocked ? "اتصال" : "قطع اتصال", act).build())
                .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, n);
    }
}
