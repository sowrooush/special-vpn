package app.specialvpn.client;

import android.content.Context;
import android.content.SharedPreferences;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;

import go.Seq;
import libv2ray.Libv2ray;

/** One-time setup of the native core. */
final class Core {
    private static boolean ready;

    private Core() {
    }

    static synchronized void prepare(Context c) throws IOException {
        if (ready) return;
        Context app = c.getApplicationContext();
        File dir = new File(app.getFilesDir(), "geo");
        // The core reads the site and IP lists as plain files, so they are unpacked once per app version.
        SharedPreferences prefs = app.getSharedPreferences("core", Context.MODE_PRIVATE);
        long installed;
        try {
            installed = app.getPackageManager().getPackageInfo(app.getPackageName(), 0).lastUpdateTime;
        } catch (android.content.pm.PackageManager.NameNotFoundException e) {
            installed = -1;
        }
        if (prefs.getLong("geo", 0) != installed) {
            if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("no geo dir");
            for (String name : new String[]{"geosite.dat", "geoip.dat"}) {
                try (InputStream in = app.getAssets().open(name)) {
                    Files.copy(in, new File(dir, name));
                }
            }
            prefs.edit().putLong("geo", installed).apply();
        }
        Seq.setContext(app);
        Libv2ray.initCoreEnv(dir.getPath(), "");
        ready = true;
    }
}
