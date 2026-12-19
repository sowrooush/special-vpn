// Drives the real Android app on an emulator against an Xray server running on the host.
// usage: node tests/android.mjs <debug apk> <xray binary for the host> <screenshot dir>
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [, , apk, xray, shots] = process.argv;
const PKG = 'app.specialvpn.client';
const ID = '11111111-2222-3333-4444-555555555555';
const HOST = '10.0.2.2'; // the host, as the emulator sees it
mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 1 << 26 });
const sh = (c) => { try { return adb('shell', c); } catch (e) { return String(e.stdout ?? '') + String(e.stderr ?? ''); } };
const shot = (n) => writeFileSync(join(shots, n + '.png'), execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 1 << 26 }));
let bad = 0;
const check = (n, ok, extra = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', n, extra); };

writeFileSync('/tmp/s.json', JSON.stringify({
  log: { loglevel: 'info' },
  inbounds: [{ sniffing: { enabled: true, destOverride: ['http', 'tls'] }, listen: '0.0.0.0', port: 23801, protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' }, streamSettings: { network: 'ws', wsSettings: { path: '/t' } } }],
  outbounds: [{ protocol: 'freedom' }],
}));
const remote = spawn(xray, ['run', '-c', '/tmp/s.json']);
let remoteLog = '';
remote.stdout.on('data', (d) => (remoteLog += d));
remote.stderr.on('data', (d) => (remoteLog += d));

async function attach() {
  let pid = '';
  for (let i = 0; i < 60 && !pid; i++) { await sleep(500); pid = sh(`pidof ${PKG}`).trim(); }
  if (!pid) throw new Error('the app is not running');
  adb('forward', 'tcp:23900', `localabstract:webview_devtools_remote_${pid}`);
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    await sleep(500);
    page = await fetch('http://127.0.0.1:23900/json').then((r) => r.json()).then((l) => l.find((x) => x.url.includes('index.html')), () => null);
  }
  if (!page) throw new Error('no page in the WebView');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, f) => { ws.onopen = r; ws.onerror = () => f(new Error('devtools refused')); });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d); };
  const js = async (expression) => {
    const r = await new Promise((ok) => { waiting.set(++id, ok); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
    if (r.error || r.result.exceptionDetails) throw new Error(JSON.stringify(r.error ?? r.result.exceptionDetails.exception?.description));
    return r.result.result.value;
  };
  const until = async (expr, ms = 30000) => { for (let t = 0; t < ms; t += 250) { if (await js(expr)) return true; await sleep(250); } return false; };
  return { js, until };
}
/** Taps a button of a system dialog once it is on screen. */
async function answer(button, name, ms = 25000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const xml = sh('uiautomator dump /sdcard/u.xml >/dev/null 2>&1; cat /sdcard/u.xml; rm -f /sdcard/u.xml');
    const m = new RegExp(`resource-id="[^"]*${button}"[^>]*bounds="\\[(\\d+),(\\d+)\\]\\[(\\d+),(\\d+)\\]"`).exec(xml);
    if (!m) continue;
    shot('dialog-' + name);
    sh(`input tap ${(+m[1] + +m[3]) >> 1} ${(+m[2] + +m[4]) >> 1}`);
    return true;
  }
  return false;
}
const PHASE = `document.querySelector('.shell').dataset.phase`;
const TAB = (i) => `document.querySelectorAll('.nav-item')[${i}].click()`;
/** An HTTP request from the phone's shell user, which is inside the VPN like any other app. */
const visit = async (host) => {
  const out = sh(`(printf 'GET / HTTP/1.0\\r\\nHost: ${host}\\r\\n\\r\\n'; sleep 6) | timeout 12 nc ${host} 80 2>&1 | head -c 200`);
  await sleep(700); // sh() blocks this process, so the server's log arrives only now
  return out;
};

try {
  console.log('android', sh('getprop ro.build.version.sdk').trim(), 'webview', sh('dumpsys webviewupdate | grep "Current WebView"').trim());
  // No permission is granted beforehand: the questions are answered on screen, as a person would.
  adb('install', '-r', apk);
  sh('settings put global hide_error_dialogs 1');
  sh('logcat -c');
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  let app = await attach();
  check('the interface opens', await app.until(`!!document.querySelector('.shell')`));
  await sleep(1000);
  shot('1-home');
  const bars = await app.js(`getComputedStyle(document.documentElement).getPropertyValue('--top') + ' ' + getComputedStyle(document.documentElement).getPropertyValue('--bottom')`);
  check('status bar height is known', parseFloat(bars) > 10, bars);

  await app.js(TAB(1));
  await app.until(`!!document.querySelector('textarea')`);
  await app.js(`(()=>{const t=document.querySelector('textarea'); t.value='vless://${ID}@${HOST}:23801?type=ws&path=%2Ft#گوشی\\nvless://${ID}@${HOST}:1?type=ws#خاموش'; t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(200);
  await app.js(`document.querySelector('.add .btn-main').click()`);
  check('import two servers', await app.until(`document.querySelectorAll('.server').length === 2`));
  check('ping finished', await app.until(`document.querySelectorAll('.ping').length === 2 && !document.querySelector('.ping[data-wait]')`), await app.js(`[...document.querySelectorAll('.ping')].map(x=>x.textContent).join(' | ')`));
  shot('2-servers');

  await app.js(TAB(0));
  await app.until(`!!document.querySelector('.power')`);
  await app.js(`document.querySelector('.power').click()`);
  if (+sh('getprop ro.build.version.sdk') >= 33) check('asked about notifications', await answer('permission_allow_button', 'notifications'));
  check('asked about the VPN', await answer('button1', 'vpn'));
  check('connected', await app.until(`${PHASE} === 'on'`), await app.js(`document.querySelector('.notice')?.textContent ?? ''`));
  check('server answers', await app.until(`/پینگ/.test(document.querySelector('.status-detail').textContent)`), await app.js(`document.querySelector('.status-detail').textContent`));
  check('Android shows the VPN', /app\.specialvpn\.client/.test(sh('dumpsys connectivity | grep -i vpn')));
  check('notification is shown', sh('dumpsys notification --noredact').includes(`pkg=${PKG}`));

  const page = await visit('example.com');
  check('foreign page loads in another app', /HTTP\/1/.test(page), page.split('\n')[0]);
  check('and it went via the server', /example\.com/.test(remoteLog), remoteLog.split('\n').filter((l) => /accepted|sniffed/.test(l)).slice(-4).join(' / '));
  for (const h of ['www.digikala.com', 'aparat.com', 'irna.ir']) await visit(h);
  check('Iranian sites never reach the server', !/digikala|aparat|irna/.test(remoteLog));
  await app.js(TAB(2));
  await sleep(2000);
  const live = await app.js(`[...document.querySelectorAll('.line')].filter(l=>l.querySelector('.tag')).map(l=>l.querySelector('.host').textContent+'='+l.querySelector('.tag').dataset.route).join(' ')`);
  check('live list', /digikala\.com=direct/.test(live) && /example\.com=proxy/.test(live), live);
  check('app list', await app.until(`document.querySelectorAll('.app-line').length > 2`), await app.js(`document.querySelectorAll('.app-line').length`));
  check('app icons', await app.until(`[...document.querySelectorAll('.app-line img')].some(i=>i.naturalWidth>0)`));
  shot('3-routes');

  // A foreign site with a rule of its own proves that names, not only Iranian addresses, pick the route.
  await app.js(`(()=>{const t=document.querySelector('.rule-form input[type=text]'); t.value='example.org'; t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(200);
  await app.js(`document.querySelector('.rule-form').requestSubmit ? document.querySelector('.rule-form').requestSubmit() : document.querySelector('.rule-form button').click()`);
  await sleep(4000);
  check('connected again after a rule change', await app.until(`${PHASE} === 'on'`));
  check('site with a direct rule loads', /HTTP\/1/.test(await visit('example.org')));
  check('and never reaches the server', !/example\.org/.test(remoteLog));
  await app.js(TAB(0));
  await sleep(800);
  shot('4-connected');

  // A lost and returned network must not need a manual reconnect.
  sh('svc wifi disable; svc data disable');
  await sleep(4000);
  sh('svc wifi enable; svc data enable');
  await sleep(12000);
  check('still works after the network came back', /HTTP\/1/.test(await visit('example.net')) && /example\.net/.test(remoteLog));

  // The tunnel lives on without its window.
  sh('input keyevent KEYCODE_HOME');
  await sleep(1500);
  check('works in the background', /HTTP\/1/.test(await visit('neverssl.com')) && /neverssl\.com/.test(remoteLog));
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  await sleep(1000);
  check('window finds the running tunnel', await app.until(`${PHASE} === 'on'`));

  await app.js(`document.querySelector('.power').click()`);
  check('disconnected', await app.until(`${PHASE} === 'off'`));
  await sleep(1500);
  remoteLog = '';
  const after = await visit('example.com');
  check('phone is online without the VPN', /HTTP\/1/.test(after) && !/example\.com/.test(remoteLog));
  check('visited-site log is gone', /No such file/.test(sh(`run-as ${PKG} ls files/run/access.log`)));

  sh(`am force-stop ${PKG}`);
  adb('shell', 'am', 'start', '-W', '-n', `${PKG}/.MainActivity`);
  app = await attach();
  await app.until(`!!document.querySelector('.shell')`);
  await app.js(TAB(1));
  check('servers survive a restart', await app.until(`document.querySelectorAll('.server').length === 2`));
} catch (e) {
  bad++;
  console.log('ERROR', e.stack);
  try { shot('error'); } catch {}
}
if (bad) console.log('---- app log\n' + sh(`run-as ${PKG} tail -n 30 files/run/access.log`));
const crash = sh(`logcat -d | grep -E "FATAL EXCEPTION|AndroidRuntime|SpecialVPN|GoLog|VpnDialogs|chromium" | tail -60`);
check('no crash in the log', !/FATAL EXCEPTION/.test(crash));
if (bad) console.log('---- log\n' + crash + '\n---- server\n' + remoteLog.slice(-3000));
remote.kill();
console.log(bad ? `${bad} FAILED` : 'ALL PASSED');
process.exit(bad ? 1 : 0);
