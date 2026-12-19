// Takes the README pictures from the interface's built-in demo data, in a headless Edge.
// usage: node scripts/shots.mjs <dist/ui> <output dir>
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';

const [, , ui, out] = process.argv;
const TYPE = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' };
const web = createServer((q, r) => {
  const path = normalize(new URL(q.url, 'http://x').pathname).replace(/^[\\/]+/, '') || 'index.html';
  try {
    r.setHeader('Content-Type', TYPE[extname(path)] ?? 'application/octet-stream');
    r.end(readFileSync(join(ui, path)));
  } catch { r.statusCode = 404; r.end(); }
});
await new Promise((ok) => web.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${web.address().port}/`;
const edge = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--remote-debugging-port=23877', '--no-first-run', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'svpn-shots-'))}`, 'about:blank']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;
for (let i = 0; i < 75 && !page; i++) { await sleep(200); page = await fetch('http://127.0.0.1:23877/json').then((r) => r.json()).then((l) => l.find((x) => x.type === 'page'), () => null); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiting = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); waiting.get(d.id)?.(d.result); };
const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
const js = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true });

async function shot(name, { query = '', width, height, mobile = false, tab = 0, connect = false, wait = 900, before = '' }) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });
  await send('Page.navigate', { url: base + query });
  await sleep(1200);
  if (mobile) await js(`document.documentElement.style.setProperty('--top','24px')`);
  if (connect) { await js(`document.querySelector('.power').click()`); await sleep(9000); }
  await js(`document.querySelectorAll('.nav-item')[${tab}].click()`);
  if (before) await js(before);
  await sleep(wait);
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64'));
}
const desk = { width: 1040, height: 700 };
const phone = { width: 375, height: 780, mobile: true };
await shot('windows', { ...desk, connect: true });
await shot('phone-home', { ...phone, query: '?as=android', connect: true });
await shot('phone-servers', { ...phone, query: '?as=android', tab: 1 });
await shot('phone-routes', { ...phone, query: '?as=android', tab: 2, connect: true, before: `[...document.querySelectorAll('h2')].find(h=>/همین حالا/.test(h.textContent))?.scrollIntoView(); document.querySelector('.main').scrollBy(0, -50)` });
await shot('phone-shut', { ...phone, query: '?as=android&blocked' });
await send('Browser.close');
web.close();
