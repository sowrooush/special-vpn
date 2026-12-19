// Real cores, end to end: a local VLESS "remote" server, and the app's own generated client config.
// usage: node tests/e2e.mjs <dir with xray.exe and the geo files>
import { spawn } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildConfig, buildProbeConfig, parseAccess } from '../src/core/config.ts';
import { parseText } from '../src/core/links.ts';
import { defaultState } from '../src/core/types.ts';

const dir = process.argv[2];
const tmp = mkdtempSync(join(tmpdir(), 'svpn-'));
const ID = '11111111-2222-3333-4444-555555555555';
const kids = [];
// Another file name, so that another VPN's rules about xray.exe do not apply to the "remote" side.
const remoteExe = join(tmp, 'remote-core.exe');
copyFileSync(join(dir, 'xray.exe'), remoteExe);
function core(name, cfg, exe = 'xray.exe') {
  const f = join(tmp, name + '.json');
  writeFileSync(f, JSON.stringify(cfg));
  const p = spawn(exe === 'xray.exe' ? join(dir, exe) : exe, ['run', '-c', f], { env: { ...process.env, XRAY_LOCATION_ASSET: dir } });
  kids.push(p);
  p.log = '';
  p.stdout.on('data', (d) => (p.log += d));
  p.stderr.on('data', (d) => (p.log += d));
  return new Promise((ok, no) => {
    const t = setInterval(() => p.log.includes('started') && (clearInterval(t), ok(p)), 50);
    p.on('exit', () => (clearInterval(t), no(new Error(name + ' exited:\n' + p.log))));
  });
}
const connect = (port, host) => new Promise((ok) => {
  const t = Date.now();
  const r = request({ host: '127.0.0.1', port, method: 'CONNECT', path: host + ':443', timeout: 15000 });
  r.on('connect', (_res, s) => {
    // The core only opens the route once bytes flow.
    s.write('GET / HTTP/1.0\r\n\r\n');
    s.on('data', () => {}); s.on('error', () => {});
    setTimeout(() => { s.destroy(); ok(Date.now() - t); }, 9000);
  });
  r.on('error', () => ok(null)); r.on('timeout', () => { r.destroy(); ok(null); });
  r.end();
});
const get = (port, url) => new Promise((ok) => {
  const t = Date.now();
  const r = request({ host: '127.0.0.1', port, path: url, headers: { Host: new URL(url).host }, timeout: 15000 }, (res) => { res.resume(); ok([res.statusCode, Date.now() - t]); });
  r.on('error', (e) => ok([e.message])); r.on('timeout', () => { r.destroy(); ok(['timeout']); });
  r.end();
});

let bad = 0;
const check = (n, ok, extra = '') => { if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', n, extra); };
try {
  const remote = await core('server', {
    log: { loglevel: 'warning' },
    inbounds: [{ tag: 'in', listen: '127.0.0.1', port: 23801, protocol: 'vless', settings: { clients: [{ id: ID }], decryption: 'none' }, streamSettings: { network: 'ws', wsSettings: { path: '/t' } } }],
    outbounds: [{ tag: 'proxy', protocol: 'freedom' }],
  }, remoteExe);
  const server = parseText(`vless://${ID}@127.0.0.1:23801?type=ws&path=%2Ft#local`).servers[0];
  const state = defaultState();
  state.settings.blockAds = true;
  state.directDomains = ['example.org'];
  state.proxyDomains = ['forced.ir'];
  const client = await core('client', buildConfig(server, state, { platform: 'windows', mode: 'proxy', port: 23802, metricsPort: 23803 }));

  const want = {
    'digikala.com': 'direct', 'snapp.ir': 'direct', 'www.shaparak.ir': 'direct', 'aparat.com': 'direct', 'telewebion.com': 'direct',
    'example.org': 'direct', 'forced.ir': 'proxy',
    'www.google.com': 'proxy', 'www.instagram.com': 'proxy', 'github.com': 'proxy', 'telegram.org': 'proxy',
    'ad-emea.doubleclick.net': 'block',
  };
  await Promise.all(Object.keys(want).map((h) => connect(23802, h)));
  const seen = Object.fromEntries(client.log.split('\n').map(parseAccess).filter(Boolean).map((a) => [a.host, a.route]));
  for (const [h, r] of Object.entries(want)) check(h, seen[h] === r, `-> ${seen[h]}`);

  const [code, ms] = await get(23802, 'http://cp.cloudflare.com/generate_204');
  check('page through the tunnel', code === 204, `${code} ${ms}ms`);
  check('server saw the tunnel traffic', /cp\.cloudflare\.com/.test(remote.log));
  check('server never saw an Iranian site', !/digikala|snapp\.ir|shaparak|aparat|telewebion/.test(remote.log));
  const vars = await fetch('http://127.0.0.1:23803/debug/vars').then((r) => r.json());
  check('traffic counters', vars.stats?.outbound?.proxy?.downlink > 0, JSON.stringify(vars.stats?.outbound));

  const dead = parseText(`vless://${ID}@127.0.0.1:1?type=ws#dead`).servers[0];
  await core('probe', { ...buildProbeConfig([server, dead], [23811, 23812]), log: { loglevel: 'warning' } });
  const [a, b] = await Promise.all([get(23811, 'http://cp.cloudflare.com/generate_204'), get(23812, 'http://cp.cloudflare.com/generate_204')]);
  check('probe: live and dead server', a[0] === 204 && b[0] !== 204, JSON.stringify([a, b]));

  // Every protocol and transport the parser produces must be accepted by the core.
  const b64 = (s) => Buffer.from(s).toString('base64');
  const K = 'Z84J2IelR9ch3k8VtlVhhs5ycBUlXA7wHBWcBrjqnAw';
  const vm = (o) => 'vmess://' + b64(JSON.stringify({ ps: 'm', add: 'a.com', port: 80, id: ID, ...o }));
  const links = [
    `vless://${ID}@a.com:443?type=tcp&security=reality&pbk=${K}&sid=ab12&sni=a.com&flow=xtls-rprx-vision`,
    `vless://${ID}@a.com:443?type=xhttp&security=reality&pbk=${K}&sni=a.com&path=/x&mode=stream-one`,
    `vless://${ID}@a.com:443?type=grpc&security=tls&serviceName=g&mode=multi&alpn=h2`,
    `vless://${ID}@a.com:443?type=httpupgrade&security=tls&host=b.com&allowInsecure=1`,
    vm({ net: 'tcp', type: 'http', host: 'b.com', path: '/' }), vm({ net: 'kcp', type: 'wechat-video', path: 'seed' }), vm({ net: 'grpc', path: 'g', tls: 'tls' }), vm({ net: 'kcp', type: 'srtp' }),
    `vmess://${b64(JSON.stringify({ ps: 'm', add: 'a.com', port: 443, id: ID, net: 'ws', tls: 'tls', path: '/' }))}`,
    'trojan://pw@a.com:443?sni=a.com', `ss://${b64('chacha20-ietf-poly1305:pw')}@a.com:80`,
    `ss://${b64('2022-blake3-aes-128-gcm:' + b64('0123456789abcdef'))}@a.com:80`,
    'hy2://pw@a.com:443?sni=a.com&obfs=salamander&obfs-password=x&insecure=1',
  ];
  for (const l of links) {
    const s = parseText(l).servers[0];
    const f = join(tmp, 't.json');
    for (const [platform, mode] of [['windows', 'proxy'], ['windows', 'tun'], ['android', 'tun']]) {
      writeFileSync(f, JSON.stringify(buildConfig(s, state, { platform, mode, port: 23820, metricsPort: 23821, directDns: ['8.8.8.8'] })));
      const out = await new Promise((ok) => { const p = spawn(join(dir, 'xray.exe'), ['run', '-test', '-c', f], { env: { ...process.env, XRAY_LOCATION_ASSET: dir } }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('exit', (c) => ok([c, o])); });
      if (out[0] !== 0) check(`config ${platform}/${mode} ${l.slice(0, 70)}`, false, out[1].split('\n').slice(-4).join(' '));
    }
  }
  console.log('configs checked:', links.length * 3);
} catch (e) { bad++; console.log('ERROR', e.message); }
for (const k of kids) k.kill();
console.log(bad ? `${bad} FAILED` : 'ALL PASSED');
process.exit(bad ? 1 : 0);
