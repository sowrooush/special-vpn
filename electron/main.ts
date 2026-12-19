import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, net, safeStorage, Tray } from 'electron';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { systemBypass } from '../src/core/config.ts';
import type { State } from '../src/core/types.ts';
import type { StartRequest } from '../src/ui/native.ts';
import { blockOff, blockOn, isBlocking } from './block.ts';
import { Core } from './core.ts';
import { getProxy, isAdmin, type ProxySettings, runAsAdmin, runAsAdminAndWait, setProxy } from './win32.ts';

const TITLE = 'Special VPN';
const res = app.isPackaged ? process.resourcesPath : join(__dirname, '..', 'resources');
const statePath = () => join(app.getPath('userData'), 'state.bin');
const backupPath = () => join(app.getPath('userData'), 'proxy-backup.json');

if (process.env.SVPN_USER_DATA) app.setPath('userData', process.env.SVPN_USER_DATA);
app.setAppUserModelId('app.specialvpn.client');

let win: BrowserWindow | undefined;
let tray: Tray | undefined;
let quitting = false;
/** Leaving has been settled, so the kill switch is not asked about (again). */
let leaving = false;
const core = new Core(join(res, 'core'));

const send = (event: string, data: unknown) => win?.webContents.send('event', event, data);

// ---- system proxy ----------------------------------------------------------

/** The user's own proxy settings are kept on disk until they are put back, so a crash cannot lose them. */
function proxyOn(port: number, state: State) {
  if (!existsSync(backupPath())) writeFileSync(backupPath(), JSON.stringify({ ours: `127.0.0.1:${port}`, prev: getProxy() }));
  else writeFileSync(backupPath(), JSON.stringify({ ...JSON.parse(readFileSync(backupPath(), 'utf8')), ours: `127.0.0.1:${port}` }));
  setProxy({ enable: 1, server: `127.0.0.1:${port}`, override: systemBypass(state).join(';') });
}

function proxyOff() {
  if (!existsSync(backupPath())) return;
  try {
    const { ours, prev } = JSON.parse(readFileSync(backupPath(), 'utf8')) as { ours: string; prev: ProxySettings };
    // Another program may have taken over the setting since; then it is not ours to undo.
    if (getProxy().server === ours) setProxy(prev);
  } catch (e) {
    console.error('proxy restore failed', e);
  }
  rmSync(backupPath(), { force: true });
}

// ---- kill switch -------------------------------------------------------------

const blockPath = () => join(app.getPath('userData'), 'block.json');
/** The filters of block.ts are in place, with or without a running tunnel. */
let blocked = false;

function engage() {
  blockOn(join(res, 'core', 'xray.exe'));
  blocked = true;
  writeFileSync(blockPath(), JSON.stringify({ at: Date.now(), uptime: uptime() }));
}

async function release() {
  if (!blocked) return;
  if (isAdmin()) {
    blockOff();
  } else {
    const args = [...(app.isPackaged ? [] : [`"${app.getAppPath()}"`]), '--unblock'].join(' ');
    const code = await runAsAdminAndWait(process.execPath, args);
    if (code === null) throw new Error('admin-declined');
    if (code !== 0) throw new Error('block-failed');
  }
  blocked = false;
  rmSync(blockPath(), { force: true });
}

/** After a crash the filters are still there, unless Windows was restarted since. */
function stillBlocked(): boolean {
  const seen = isBlocking();
  if (seen !== null) return seen;
  try {
    const { at, uptime: then } = JSON.parse(readFileSync(blockPath(), 'utf8')) as { at: number; uptime: number };
    const booted = Date.now() - uptime() * 1000;
    return Math.abs(booted - (at - then * 1000)) < 600e3;
  } catch {
    return false;
  }
}

// ---- connection --------------------------------------------------------------

const status = () => ({ running: core.running, serverId: core.serverId, since: core.since, blocked });

function announce(error?: string) {
  send('status', { ...status(), error });
  updateTray();
}

/** A newer request owns the core; an older one that fails late must not tear it down. */
let request = 0;

async function connect(req: StartRequest) {
  const mine = ++request;
  if (req.mode === 'tun' && !isAdmin()) throw new Error('need-admin');
  const state: State = JSON.parse(req.stateJson);
  try {
    // Before the core starts, so that switching servers leaves no gap either.
    if (state.settings.killSwitch) engage();
    else await release();
    await core.start(req.server, state, req.mode);
    if (mine !== request) return;
    if (req.mode === 'proxy') proxyOn(core.port, state);
    else proxyOff();
  } catch (e) {
    if (mine !== request) throw e;
    await core.stop();
    proxyOff();
    announce();
    throw e;
  }
  announce();
}

async function disconnect() {
  request++;
  proxyOff();
  await core.stop();
  announce();
}

core.on('lost', () => {
  proxyOff();
  announce('core-lost');
});
core.on('traffic', (t) => send('traffic', t));
core.on('access', (a) => send('access', a));

// ---- window and tray ---------------------------------------------------------

const icon = (name: string) => nativeImage.createFromPath(join(res, 'icons', name));

function createWindow(show: boolean) {
  win = new BrowserWindow({
    width: 1040,
    height: 700,
    minWidth: 380,
    minHeight: 600,
    show: false,
    title: TITLE,
    icon: icon('app.png'),
    backgroundColor: '#f6f8f8',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#16302f', height: 40 },
    webPreferences: { preload: join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
  });
  win.setMenu(null);
  win.loadFile(join(__dirname, 'ui', 'index.html'));
  if (show) win.once('ready-to-show', () => win?.show());
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win?.hide();
  });
  // Windows is logging off or shutting down: only synchronous work still happens.
  win.on('session-end', () => {
    proxyOff();
    core.killNow();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function updateTray() {
  if (!tray) return;
  tray.setImage(icon(core.running ? 'tray-on.png' : 'tray-off.png'));
  tray.setToolTip(`${TITLE} - ${core.running ? 'وصل' : blocked ? 'اینترنت بسته است' : 'قطع'}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: core.running ? 'قطع اتصال' : 'اتصال', click: () => send('command', { type: 'toggle' }) },
      { label: 'باز کردن برنامه', click: showWindow },
      { type: 'separator' },
      { label: 'خروج', click: () => app.quit() },
    ]),
  );
}

// ---- requests from the interface -----------------------------------------------

const handlers: Record<string, (...a: any[]) => unknown> = {
  load() {
    if (!existsSync(statePath())) return null;
    try {
      return safeStorage.decryptString(readFileSync(statePath()));
    } catch (e) {
      // Kept aside rather than overwritten by the next save.
      console.error('state unreadable', e);
      renameSync(statePath(), statePath() + '.broken');
      return null;
    }
  },
  save(json: string) {
    writeFileSync(statePath() + '.tmp', safeStorage.encryptString(json));
    renameSync(statePath() + '.tmp', statePath());
  },
  start: connect,
  stop: disconnect,
  status,
  async setKillSwitch(on: boolean) {
    if (on) return; // it takes hold with the next connection
    await release();
    announce();
  },
  ping: (servers) => core.ping(servers, (id, ms) => send('ping', { id, ms })),
  check: () => core.check(),
  async fetchSub(url: string) {
    if (!/^https?:\/\//i.test(url)) throw new Error('bad-url');
    const r = await net.fetch(url, { headers: { 'User-Agent': `SpecialVPN/${app.getVersion()}` }, signal: AbortSignal.timeout(25000), cache: 'no-store' });
    if (!r.ok) throw new Error('http-' + r.status);
    const body = await r.text();
    if (body.length > 8e6) throw new Error('too-big');
    return { body, userInfo: r.headers.get('subscription-userinfo'), title: r.headers.get('profile-title') };
  },
  readClipboard: () => clipboard.readText(),
  writeClipboard: (t: string) => clipboard.writeText(t),
  async clipboardImage() {
    for (const item of await clipboard.read()) {
      const type = item.types.find((t) => t.startsWith('image/'));
      if (!type) continue;
      const data = Buffer.from(await ((await item.getType(type)) as Blob).arrayBuffer());
      return `data:${type};base64,${data.toString('base64')}`;
    }
    return null;
  },
  setAutoStart(on: boolean) {
    if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  },
  isAdmin,
  async restartAsAdmin() {
    proxyOff();
    await core.stop();
    app.releaseSingleInstanceLock();
    const args = [...(app.isPackaged ? [] : [`"${app.getAppPath()}"`]), '--connect'].join(' ');
    if (!runAsAdmin(process.execPath, args)) {
      app.requestSingleInstanceLock();
      announce();
      throw new Error('admin-declined');
    }
    leaving = true;
    app.quit();
  },
  wantsConnect: () => process.argv.includes('--connect'),
};

async function askLeave() {
  const { response } = await dialog.showMessageBox({
    type: 'warning',
    title: TITLE,
    message: 'کیل سوییچ روشن است',
    detail: 'اگر اینترنت بسته بماند، تا باز کردن دوباره‌ی برنامه یا ری‌استارت ویندوز هیچ برنامه‌ای به اینترنت وصل نمی‌شود.',
    buttons: ['خروج، اینترنت بسته بماند', 'خروج و باز کردن اینترنت', 'لغو'],
    defaultId: 2,
    cancelId: 2,
    noLink: true,
  });
  if (response === 2) return;
  if (response === 1) {
    try {
      await release();
    } catch (e) {
      dialog.showErrorBox(TITLE, 'اینترنت باز نشد. ویندوز را ری‌استارت کنید.');
      console.error(e);
      return;
    }
  }
  leaving = true;
  app.quit();
}

if (process.argv.includes('--unblock')) {
  // Run as administrator by release(), or by the uninstaller.
  try {
    blockOff();
    rmSync(blockPath(), { force: true });
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    proxyOff(); // left over from a crash or power loss
    blocked = stillBlocked();
    ipcMain.handle('call', async (e, name: string, args: unknown[]) => {
      if (e.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(handlers, name)) throw new Error('denied');
      try {
        return { ok: await handlers[name](...args) };
      } catch (err) {
        return { error: (err as Error).message };
      }
    });
    tray = new Tray(icon('tray-off.png'));
    tray.on('click', showWindow);
    updateTray();
    createWindow(!process.argv.includes('--hidden'));
  });
  let cleaned = false;
  app.on('before-quit', (e) => {
    if (blocked && !leaving) {
      e.preventDefault();
      askLeave();
      return;
    }
    quitting = true;
    if (cleaned) return;
    e.preventDefault();
    proxyOff();
    core.stop().finally(() => {
      cleaned = true;
      app.quit();
    });
  });
  app.on('will-quit', () => {
    proxyOff();
    core.killNow();
  });
}
