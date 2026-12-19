package app.specialvpn.client;

import android.annotation.SuppressLint;
import android.app.PendingIntent;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.service.quicksettings.TileService;

/** On/off tile for the quick settings panel. It reconnects to the last server. */
public final class Tile extends TileService {
    @Override
    public void onStartListening() {
        android.service.quicksettings.Tile t = getQsTile();
        if (t == null) return;
        t.setState(TunnelService.running ? android.service.quicksettings.Tile.STATE_ACTIVE : android.service.quicksettings.Tile.STATE_INACTIVE);
        t.updateTile();
    }

    @Override
    public void onClick() {
        Intent service = new Intent(this, TunnelService.class);
        if (TunnelService.running) startService(service.setAction(TunnelService.STOP));
        else if (TunnelService.requestFile(this).exists() && VpnService.prepare(this) == null) startForegroundService(service);
        else openApp();
    }

    @SuppressLint("StartActivityAndCollapseDeprecated")
    private void openApp() {
        Intent app = new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this, 2, app, PendingIntent.FLAG_IMMUTABLE));
        else startActivityAndCollapse(app);
    }
}
