// The kill switch and the whole-system mode, against the installed Windows app. Needs administrator rights.
// It cuts this machine off the internet for minutes at a time, so it is meant for a throwaway machine (.github/workflows/windows.yml).
// usage: node tests/killswitch.mjs <installed exe>
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { lookup } from 'node:dns/promises';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

if (!process.env.CI) throw new Error('This would take your own computer offline. It only runs on a build server.');
const exe = process.argv[2];
const coreExe = join(dirname(exe), 'resources', 'core', 'xray.exe');
const tmp = mkdtempSync(join(tmpdir(), 'svpn-kill-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const T0 = Date.now();
const check = (n, ok, extra = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', `[${((Date.now() - T0) / 1000).toFixed(0)}s]`, n, String(extra).slice(0, 300)); };

// Every plain web page that went through the VPN comes back as this text; the real page means it went around.
const web = createServer((_q, r) => r.end('VIA-VPN'));
await new Promise((r) => web.listen(23880, '127.0.0.1', r));
writeFileSync(join(tmp, 's.json'), JSON.stringify({
  log: { loglevel: 'warning' },
  inbounds: [{ listen: '0.0.0.0', port: 23801, protocol: 'shadowsocks', settings: { method: 'aes-256-gcm', password: 'test', network: 'tcp,udp' } }],
  outbounds: [{ tag: 'out', protocol: 'freedom' }, { tag: 'web', protocol: 'freedom', settings: { redirect: '127.0.0.1:23880', finalRules: [{ action: 'allow' }] } }],
  routing: { rules: [{ port: '80', outboundTag: 'web' }] },
}));
// Started from the app's own core file: the rules let that file through, so the "server" keeps its internet.
const remote = spawn(coreExe, ['run', '-c', join(tmp, 's.json')]);
let remoteLog = '';
remote.stdout.on('data', (d) => (remoteLog += d));

const curl = (...a) => new Promise((r) => execFile('curl.exe', ['-s', '-m', '8', ...a], { encoding: 'utf8' }, (e, out) => r(e && !out ? 'ERR' + e.code : out)));
const what = (body) => (body.includes('VIA-VPN') ? 'vpn' : /Example Domain/i.test(body) ? 'real' : 'none');
const ip = (await lookup('example.com', 4)).address;
/** By address, so that a failed name lookup cannot pass for a closed door. */
const page = async (seconds = '8') => what(await curl('-m', seconds, '--resolve', `example.com:80:${ip}`, 'http://example.com/'));
const stunIp = (await lookup('stun.l.google.com', 4)).address;
/** UDP, as WebRTC uses it to learn the real address. */
const stun = () => new Promise((done) => {
  const s = createSocket('udp4');
  const end = (v) => { clearTimeout(t); s.close(); done(v); };
  const t = setTimeout(() => end(false), 4000);
  s.on('message', () => end(true));
  s.on('error', () => end(false));
  s.send(Buffer.from('000100002112a442' + '0102030405060708090a0b0c', 'hex'), 19302, stunIp);
});

// The core ties its connections to the network card, so the server must not sit on the loopback address.
const lan = Object.values(networkInterfaces()).flat().find((a) => a.family === 'IPv4' && !a.internal).address;
console.log('server at', lan);

let app;
let appLog = '';
async function launch() {
  const p = spawn(exe, ['--remote-debugging-port=23899'], { env: { ...process.env, SVPN_USER_DATA: join(tmp, 'data'), SVPN_DEBUG: '1', ELECTRON_ENABLE_LOGGING: '1' } });
  for (const s of [p.stdout, p.stderr]) s.on('data', (d) => (appLog += d));
  let target;
  for (let i = 0; i < 150 && !target; i++) {
    await sleep(200);
    target = await fetch('http://127.0.0.1:23899/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null);
  }
  if (!target) throw new Error('window did not open');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  const until = async (expr, ms = 40000) => { for (let t = 0; t < ms; t += 200) { if (await js(expr)) return true; await sleep(200); } return false; };
  const shot = async (name) => { mkdirSync('shots', { recursive: true }); writeFileSync(`shots/${name}.png`, Buffer.from((await send('Page.captureScreenshot')).data, 'base64')); };
  await until(`!!document.querySelector('.shell')`);
  return { p, js, until, shot };
}
const PHASE = `document.querySelector('.shell').dataset.phase`;
const SHUT = `document.querySelector('.shell').dataset.blocked !== undefined`;
const tab = (i) => app.js(`document.querySelectorAll('.nav-item')[${i}].click()`).then(() => sleep(200));
const type = (sel, text) => app.js(`(()=>{const t=document.querySelector(${JSON.stringify(sel)}); t.value=${JSON.stringify(text)}; t.dispatchEvent(new Event('input',{bubbles:true}))})()`).then(() => sleep(150));
const power = () => app.js(`document.querySelector('.power').click()`);
const notice = () => app.js(`document.querySelector('.notice')?.textContent ?? ''`);
const cores = () => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='xray.exe' and ParentProcessId=${app.p.pid}").ProcessId`], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean).map(Number);

// Runs all the way through: no request may ever get the real page while the switch is on.
let watching = false;
const seen = { vpn: 0, none: 0, real: 0 };
const leaks = [];
const watcher = (async () => {
  for (;;) {
    if (watching === null) return;
    if (!watching) { await sleep(50); continue; }
    const at = Date.now();
    const w = await page('2');
    if (watching) { seen[w]++; if (w === 'real') leaks.push(((at - T0) / 1000).toFixed(1) + 's'); }
    await sleep(30);
  }
})();

try {
  check('before: open internet', (await page()) === 'real', await page());
  const udpWorks = await stun();
  console.log('before: STUN answers', udpWorks);

  app = await launch();
  await tab(1);
  await type('textarea', `ss://${Buffer.from('aes-256-gcm:test').toString('base64')}@${lan.replaceAll('.', '-')}.sslip.io:23801#server`);
  await app.js(`document.querySelector('.add .btn-main').click()`);
  check('server added', await app.until(`document.querySelectorAll('.server').length === 1`));
  await tab(2);
  await type('.rule-form input[type=text]', 'example.org');
  await app.js(`document.querySelector('.rule-form').requestSubmit()`);

  // Whole-system mode by itself first.
  await tab(3);
  await app.js(`document.querySelectorAll('.modes .radio')[1].click()`);
  await tab(0);
  await power();
  check('whole-system mode connects', await app.until(`${PHASE} === 'on'`), await notice());
  await sleep(3000);
  check('a program without proxy settings goes through the VPN', (await page()) === 'vpn');
  check('name lookup works in the tunnel', what(await curl('http://example.com/')) === 'vpn');
  // Windows' curl fetches revocation lists over port 80, where this test's server answers with its own text.
  const https = await curl('--ssl-no-revoke', '-S', '--stderr', '-', '-o', 'NUL', '-w', '%{http_code} lookup %{time_namelookup}s total %{time_total}s', 'https://www.google.com/generate_204');
  check('https works in the tunnel', https.startsWith('204'), https);
  check('a direct site stays direct', what(await curl('http://example.org/')) === 'real');
  const asked = remoteLog;
  check('the server saw the https site, not the direct one', /www\.google\.com:443/.test(asked) && !/example\.org/.test(asked));
  await power();
  check('disconnects', await app.until(`${PHASE} === 'off'`));
  await sleep(1500);
  check('internet is normal again without the kill switch', (await page()) === 'real');

  // Kill switch on.
  await tab(3);
  await app.js(`[...document.querySelectorAll('.switch-row')].find(r=>/بستن اینترنت/.test(r.textContent)).querySelector('input').click()`);
  await sleep(500);
  await app.shot('settings');
  check('switching it on does not cut an unconnected computer off', (await page()) === 'real');
  await tab(0);
  await power();
  check('connects with the kill switch', await app.until(`${PHASE} === 'on'`), await notice());
  watching = true;
  await sleep(3000);
  check('VPN works', (await page()) === 'vpn');
  check('names work', what(await curl('http://example.com/')) === 'vpn');
  check('direct site works', what(await curl('http://example.org/')) === 'real');
  await app.shot('connected');

  for (const pid of cores()) process.kill(pid);
  check('core crash: the app says the internet is shut', await app.until(SHUT), await notice());
  check('core crash: web is shut', (await page()) === 'none');
  check('core crash: UDP is shut', !(await stun()));
  check('core crash: lookups are shut', /ERR/.test(await curl('http://example.net/')));
  await app.shot('shut');

  await power();
  check('reconnects from the shut state', await app.until(`${PHASE} === 'on'`), await notice());
  await sleep(3000);
  check('VPN works again', (await page()) === 'vpn');

  // A setting that restarts the core.
  await tab(2);
  await app.js(`document.querySelectorAll('.switch-row input')[1].click()`);
  await sleep(6000);
  check('survives a restart of the core', (await app.until(`${PHASE} === 'on'`)) && (await page()) === 'vpn');

  await tab(0);
  await power();
  check('disconnect: the app says the internet is shut', await app.until(SHUT));
  check('disconnect: web is shut', (await page()) === 'none');

  await power();
  await app.until(`${PHASE} === 'on'`);
  execFileSync('taskkill', ['/F', '/PID', String(app.p.pid)]);
  await sleep(2500);
  check('app killed: web is shut', (await page()) === 'none');
  check('app killed: UDP is shut', !(await stun()));
  app = await launch();
  check('a new start knows the internet is shut', await app.until(SHUT));

  watching = false;
  await sleep(2500);
  check('no request went around the VPN at any moment', seen.real === 0 && seen.vpn > 3 && seen.none > 3, JSON.stringify(seen) + ' ' + leaks.join(' '));
  await app.js(`document.querySelector('.unblock').click()`);
  check('switching it off opens the internet', (await app.until(`!(${SHUT})`)) && (await page()) === 'real', await notice());

  // Uninstalling must not leave anybody offline.
  await tab(3);
  await app.js(`[...document.querySelectorAll('.switch-row')].find(r=>/بستن اینترنت/.test(r.textContent)).querySelector('input').click()`);
  await tab(0);
  await power();
  await app.until(`${PHASE} === 'on'`);
  execFileSync('taskkill', ['/F', '/PID', String(app.p.pid)]);
  await sleep(2000);
  check('shut before uninstalling', (await page()) === 'none');
  remote.kill();
  await sleep(500);
  execFileSync(join(dirname(exe), 'Uninstall Special VPN.exe'), ['/S']);
  let open = false;
  for (let i = 0; i < 30 && !open; i++) { await sleep(2000); open = (await page('3')) === 'real'; }
  check('uninstalling opens the internet', open);
} catch (e) {
  bad++;
  console.log('ERROR', e.stack);
  try { await app.shot('error'); } catch {}
} finally {
  watching = null;
  if (existsSync(exe)) try { execFileSync(exe, ['--unblock'], { timeout: 30000 }); } catch (e) { console.log('unblock', e.message); }
  remote.kill();
}
if (bad) console.log('---- app\n' + appLog.slice(-9000) + '\n---- server\n' + remoteLog.slice(-2500));
console.log(bad ? `${bad} FAILED` : 'ALL PASSED');
process.exit(bad ? 1 : 0);
