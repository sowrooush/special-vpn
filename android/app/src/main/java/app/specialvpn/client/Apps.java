package app.specialvpn.client;

import android.Manifest;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.text.Collator;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Installed apps, and which of them are Iranian. */
final class Apps {
    /** Well-known Iranian apps whose package name does not start with "ir.". */
    private static final String[] KNOWN = {
            "cab.snapp.", "com.adpdigital.mbs.ayande", "com.farsitel.bazaar", "com.digikala", "taxi.tapsi.", "app.rbmain.a",
            "com.sadadpsp.eva", "com.aparat", "com.parsmobapp", "com.mydigipay.", "com.samanpr.", "com.pmb.mobile",
            "com.bpm.", "mob.banking.android.",
    };

    private Apps() {
    }

    static boolean isIranian(String id) {
        if (id.startsWith("ir.")) return true;
        for (String k : KNOWN) if (id.startsWith(k)) return true;
        return false;
    }

    static List<String> iranian(Context c) {
        List<String> out = new ArrayList<>();
        for (ApplicationInfo a : c.getPackageManager().getInstalledApplications(0)) if (isIranian(a.packageName)) out.add(a.packageName);
        return out;
    }

    /** Apps that use the internet, sorted by name. System parts without a launcher icon are left out. */
    static JSONArray list(Context c) throws JSONException {
        PackageManager pm = c.getPackageManager();
        List<JSONObject> apps = new ArrayList<>();
        for (PackageInfo p : pm.getInstalledPackages(PackageManager.GET_PERMISSIONS)) {
            String id = p.packageName;
            if (id.equals(c.getPackageName()) || p.applicationInfo == null || !usesInternet(p)) continue;
            boolean system = (p.applicationInfo.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            if (system && pm.getLaunchIntentForPackage(id) == null) continue;
            apps.add(new JSONObject()
                    .put("id", id)
                    .put("name", p.applicationInfo.loadLabel(pm).toString())
                    .put("icon", MainActivity.ORIGIN + "/icon/" + id)
                    .put("iranian", isIranian(id)));
        }
        Collator order = Collator.getInstance(new Locale("fa"));
        apps.sort((a, b) -> order.compare(a.optString("name"), b.optString("name")));
        return new JSONArray(apps);
    }

    private static boolean usesInternet(PackageInfo p) {
        if (p.requestedPermissions != null) for (String x : p.requestedPermissions) if (Manifest.permission.INTERNET.equals(x)) return true;
        return false;
    }

    static byte[] icon(Context c, String id) throws PackageManager.NameNotFoundException {
        Drawable d = c.getPackageManager().getApplicationIcon(id);
        Bitmap b = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888);
        d.setBounds(0, 0, 96, 96);
        d.draw(new Canvas(b));
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        b.compress(Bitmap.CompressFormat.PNG, 100, out);
        b.recycle();
        return out.toByteArray();
    }
}
