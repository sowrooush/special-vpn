// Drives the real Windows app against a local VLESS server: import, ping, connect, system proxy, crash recovery.
// usage: node tests/app.mjs <path to electron.exe or the packaged exe> [app dir, for electron.exe]
// While it runs, the Windows proxy setting points at the app for a few seconds at a time; it checks that it is put back.
import { execFileSync, spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const [, , exe, appDir] = process.argv;
const core = appDir ? resolve(appDir, 'resources/core') : join(dirname(exe), 'resources/core');
const tmp = mkdtempSync(join(tmpdir(), 'svpn-app-'));
const ID = '11111111-2222-3333-4444-555555555555';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (n, ok, extra = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', n, extra); };

writeFileSync(join(tmp, 's.json'), JSON.stringify({
  log: { loglevel: 'warning' },
  inbounds: [{ listen: '127.0.0.1', port: 23801, protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' }, streamSettings: { network: 'ws', wsSettings: { path: '/t' } } }],
  outbounds: [{ protocol: 'freedom' }],
}));
// Another file name, so that rules about xray.exe (ours, or another VPN's on this PC) do not apply to the "remote" side.
copyFileSync(join(core, 'xray.exe'), join(tmp, 'remote-core.exe'));
const remote = spawn(join(tmp, 'remote-core.exe'), ['run', '-c', join(tmp, 's.json')], { windowsHide: true });
let remoteLog = '';
remote.stdout.on('data', (d) => (remoteLog += d));

const KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
function proxy() {
  const out = execFileSync('reg', ['query', KEY], { encoding: 'utf8' });
  const get = (n) => new RegExp(`\\b${n}\\s+REG_\\w+\\s+(.*)`).exec(out)?.[1].trim() ?? null;
  return { on: Number(get('ProxyEnable')), server: get('ProxyServer'), bypass: get('ProxyOverride') };
}

async function launch() {
  const p = spawn(exe, [...(appDir ? [resolve(appDir)] : []), '--remote-debugging-port=23899'], { env: { ...process.env, SVPN_USER_DATA: join(tmp, 'data') } });
  p.stderr.on('data', (d) => process.env.DEBUG && process.stdout.write(d));
  p.stdout.on('data', (d) => process.env.DEBUG && process.stdout.write(d));
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    await sleep(200);
    page = await fetch('http://127.0.0.1:23899/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null);
  }
  if (!page) throw new Error('window did not open');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  const until = async (expr, ms = 25000) => { for (let t = 0; t < ms; t += 150) { if (await js(expr)) return true; await sleep(150); } return false; };
  const shot = async (name) => writeFileSync(join(tmp, name), Buffer.from((await send('Page.captureScreenshot')).data, 'base64'));
  await until(`!!document.querySelector('.shell')`);
  return { p, js, until, shot };
}
const via = (port, url) => new Promise((ok) => {
  const r = request({ host: '127.0.0.1', port, path: url, headers: { Host: new URL(url).host }, timeout: 15000 }, (res) => { res.resume(); ok(res.statusCode); });
  r.on('error', (e) => ok(e.code)); r.on('timeout', () => { r.destroy(); ok('timeout'); });
  r.end();
});
const PHASE = `document.querySelector('.shell').dataset.phase`;
const TAB = (i) => `document.querySelectorAll('.nav-item')[${i}].click()`;

const before = proxy();
console.log('proxy before:', JSON.stringify({ on: before.on, server: before.server }));
let app;
try {
  app = await launch();
  await app.js(TAB(1));
  await app.until(`!!document.querySelector('textarea')`);
  await app.js(`(()=>{const t=document.querySelector('textarea'); t.value='vless://${ID}@127.0.0.1:23801?type=ws&path=%2Ft#محلی\\nvless://${ID}@127.0.0.1:1?type=ws#خاموش'; t.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(100);
  await app.js(`document.querySelector('.add .btn-main').click()`);
  check('import two servers', await app.until(`document.querySelectorAll('.server').length === 2`));
  check('ping finished', await app.until(`document.querySelectorAll('.ping').length === 2 && !document.querySelector('.ping[data-wait]')`), await app.js(`[...document.querySelectorAll('.ping')].map(x=>x.textContent).join(' | ')`));

  await app.js(TAB(0));
  await app.until(`!!document.querySelector('.power')`);
  await app.js(`document.querySelector('.power').click()`);
  check('connected', await app.until(`${PHASE} === 'on'`));
  const on = proxy();
  check('Windows proxy points at the app', on.on === 1 && /^127\.0\.0\.1:\d+$/.test(on.server ?? ''), on.server);
  check('.ir bypasses the app entirely', on.bypass?.split(';').includes('*.ir'));
  check('server answers', await app.until(`/پینگ/.test(document.querySelector('.status-detail').textContent)`), await app.js(`document.querySelector('.status-detail').textContent`));
  const port = Number(on.server.split(':')[1]);
  check('foreign page via server', (await via(port, 'http://example.com/')) === 200 && /example\.com/.test(remoteLog));
  const t0 = Date.now();
  check('new site opens quickly', (await via(port, 'http://www.google.com/generate_204')) === 204 && Date.now() - t0 < 3000, `${Date.now() - t0}ms`);
  await via(port, 'http://www.digikala.com/');
  await via(port, 'http://aparat.com/');
  check('Iranian page not via server', !/digikala|aparat/.test(remoteLog));
  await app.shot('home.png');
  await app.js(TAB(2));
  await sleep(1500);
  const live = await app.js(`[...document.querySelectorAll('.line')].map(l=>l.querySelector('.host').textContent+'='+l.querySelector('.tag').dataset.route).join(' ')`);
  check('live list', /digikala\.com=direct/.test(live) && /example\.com=proxy/.test(live), live);
  await app.shot('routes.png');

  const children = () => execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "Name='xray.exe' and ParentProcessId=${app.p.pid}").ProcessId`], { encoding: 'utf8' }).trim().split(/\s+/).filter(Boolean).map(Number);
  const oldCore = children()[0];
  // Force a site to the other route from the live list: the core restarts with the new rule.
  await app.js(`[...document.querySelectorAll('.line')].find(l=>/aparat/.test(l.textContent)).querySelector('.btn-small').click()`);
  // The window shows "connected" until the restart begins, so wait for the new core itself.
  for (let i = 0; i < 20 && [oldCore, undefined].includes(children()[0]); i++) await sleep(200);
  await app.until(`${PHASE} === 'on'`);
  await via(Number(proxy().server.split(':')[1]), 'http://aparat.com/');
  check('new rule applied while connected', /aparat/.test(remoteLog));

  await app.js(TAB(0));
  await app.until(`!!document.querySelector('.power')`);
  await app.js(`document.querySelector('.power').click()`);
  check('disconnected', await app.until(`${PHASE} === 'off'`));
  check('proxy restored', JSON.stringify(proxy()) === JSON.stringify(before));

  check('no core left after disconnect', children().length === 0);
  await app.js(`document.querySelector('.power').click()`);
  await app.until(`${PHASE} === 'on'`);
  for (const pid of children()) process.kill(pid);
  check('core crash is noticed', await app.until(`${PHASE} === 'off' && !!document.querySelector('.notice[data-bad]')`), await app.js(`document.querySelector('.notice')?.textContent`));
  check('proxy restored after core crash', JSON.stringify(proxy()) === JSON.stringify(before));

  await app.js(`document.querySelector('.power').click()`);
  await app.until(`${PHASE} === 'on'`);
  const orphan = children()[0];
  app.p.kill(); // TerminateProcess: no chance to clean up
  const killed = Date.now();
  let alive = true;
  while (alive && Date.now() - killed < 20000) {
    await sleep(100);
    try { process.kill(orphan, 0); } catch { alive = false; }
  }
  check('core dies with a killed app', Date.now() - killed < 3000, `${Date.now() - killed}ms`);
  app = await launch();
  check('next start restores the proxy', JSON.stringify(proxy()) === JSON.stringify(before));
  await app.js(TAB(1));
  check('servers survive a restart', await app.until(`document.querySelectorAll('.server').length === 2`));
  check('saved state is encrypted', !readFileSync(join(tmp, 'data/state.bin')).includes(ID));
} catch (e) {
  bad++;
  console.log('ERROR', e.stack);
} finally {
  app?.p.kill();
  remote.kill();
}
await sleep(500);
const after = proxy();
check('proxy at the end is as before', JSON.stringify(after) === JSON.stringify(before), JSON.stringify({ on: after.on, server: after.server }));
console.log('screenshots:', tmp);
console.log(bad ? `${bad} FAILED` : 'ALL PASSED');
process.exit(bad ? 1 : 0);
