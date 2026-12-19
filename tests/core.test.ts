import assert from 'node:assert/strict';
import { test } from 'node:test';
import { b64decode, parseText, parseUserInfo } from '../src/core/links.ts';
import { accessReader, buildConfig, normalizeDomain, parseAccess, systemBypass } from '../src/core/config.ts';
import { defaultState } from '../src/core/types.ts';

const ID = '11111111-2222-3333-4444-555555555555';
const one = (l: string) => {
  const r = parseText(l);
  assert.equal(r.servers.length, 1, 'should parse: ' + l);
  return r.servers[0];
};
const b64 = (s: string) => Buffer.from(s).toString('base64');

test('vless reality + xhttp with a raw Persian name', () => {
  const s = one(`vless://${ID}@example.com:443?type=xhttp&security=reality&pbk=KEY&sid=ab&sni=a.com&fp=firefox&path=%2Fx&extra=%7B%22noGRPCHeader%22%3Atrue%7D#آلمان ۱`);
  assert.equal(s.name, 'آلمان ۱');
  assert.equal(s.outbound.streamSettings.realitySettings.publicKey, 'KEY');
  assert.deepEqual(s.outbound.streamSettings.xhttpSettings, { path: '/x', mode: 'auto', extra: { noGRPCHeader: true } });
});

test('IPv6 host and vision flow', () => {
  const s = one(`vless://${ID}@[2001:db8::1]:8443?security=tls&flow=xtls-rprx-vision&sni=a.com`);
  assert.equal(s.address, '2001:db8::1');
  assert.equal(s.outbound.settings.flow, 'xtls-rprx-vision');
});

test('vmess', () => {
  const s = one('vmess://' + b64(JSON.stringify({ v: '2', ps: 'هلند', add: 'h.com', port: '443', id: ID, net: 'ws', host: 'c.com', path: '/w', tls: 'tls' })));
  assert.equal(s.name, 'هلند');
  assert.deepEqual(s.outbound.streamSettings.wsSettings, { path: '/w', host: 'c.com' });
});

test('shadowsocks: SIP002, legacy and plain', () => {
  for (const l of [`ss://${b64('aes-256-gcm:p@ss')}@1.2.3.4:80#a`, `ss://${b64('aes-256-gcm:p@ss@1.2.3.4:80')}#a`, 'ss://aes-256-gcm:p%40ss@1.2.3.4:80#a'])
    assert.equal(one(l).outbound.settings.password, 'p@ss');
});

test('trojan defaults to tls; insecure links are flagged, not passed on', () => {
  const s = one('trojan://pw@h.com:443?allowInsecure=1#t');
  assert.equal(s.outbound.streamSettings.security, 'tls');
  assert.equal(s.warning, 'insecure');
  assert.equal(s.outbound.streamSettings.tlsSettings.allowInsecure, undefined);
});

test('base64 subscription, junk lines and urls', () => {
  const r = parseText(b64(`vless://${ID}@a.com:1#x\nvless://broken\ntrojan://p@b.com:2#y\n`));
  assert.equal(r.servers.length, 2);
  assert.equal(r.failed, 1);
  assert.deepEqual(parseText('https://panel.example/sub/abc').urls, ['https://panel.example/sub/abc']);
  assert.equal(parseText('سلام').servers.length, 0);
  assert.equal(b64decode('not base64!'), null);
});

test('Xray JSON subscription', () => {
  const r = parseText(JSON.stringify([{
    remarks: 'j',
    outbounds: [
      { tag: 'direct', protocol: 'freedom' },
      { tag: 'proxy', protocol: 'vless', settings: { vnext: [{ address: 'a.com', port: 443, users: [{ id: ID }] }] } },
    ],
  }]));
  assert.equal(r.servers[0].name, 'j');
  assert.equal(r.servers[0].address, 'a.com');
});

test('ids are stable across refreshes', () => {
  assert.equal(one(`vless://${ID}@a.com:1#x`).id, one(`vless://${ID}@a.com:1#x`).id);
});

test('user info header', () => {
  assert.deepEqual(parseUserInfo('upload=1; download=2; total=10; expire=99'), { used: 3, total: 10, expire: 99 });
});

test('domain input', () => {
  assert.equal(normalizeDomain('https://www.Digikala.com/x?y'), 'digikala.com');
  assert.equal(normalizeDomain('*.foo.ir'), 'foo.ir');
  assert.match(normalizeDomain('سایت.ایران')!, /^xn--.+\.xn--mgba3a4f16a$/);
  assert.equal(normalizeDomain('not a domain'), null);
  assert.equal(normalizeDomain('localhost'), null);
});

test('a user rule beats the Iran rule', () => {
  const st = defaultState();
  st.proxyDomains = ['foo.ir'];
  const c = buildConfig(one(`vless://${ID}@a.com:1#x`), st, { platform: 'windows', mode: 'proxy', port: 1 });
  const idx = (f: (r: any) => boolean) => c.routing.rules.findIndex(f);
  const user = idx((r) => r.domain?.includes('domain:foo.ir'));
  assert.ok(user >= 0 && user < idx((r) => r.domain?.includes('domain:ir')));
  assert.ok(!systemBypass(st).includes('*.ir'));
  assert.ok(systemBypass(defaultState()).includes('*.ir'));
});

test('access log', () => {
  const p = '2026/12/19 10:00:00.123 from 127.0.0.1:5000 accepted ';
  assert.deepEqual(parseAccess(p + '//digikala.com:443 [in -> direct]'), { host: 'digikala.com', route: 'direct' });
  assert.deepEqual(parseAccess(p + 'tcp:x.com:443 [in >> proxy]'), { host: 'x.com', route: 'proxy' });
  assert.deepEqual(parseAccess(p + 'http://a.com/p?q=1 [in -> proxy]'), { host: 'a.com', route: 'proxy' });
  assert.deepEqual(parseAccess(p + 'udp:[2001:db8::1]:443 [in -> proxy]'), { host: '2001:db8::1', route: 'proxy' });
  assert.equal(parseAccess(p + 'https://1.1.1.1/dns-query [dns-remote -> proxy]'), null);
  assert.equal(parseAccess('warning: x'), null);
});

test('names for bare addresses', () => {
  const read = accessReader();
  const p = '2026/12/19 10:00:00.123 ';
  assert.equal(read(p + 'DOH//1.1.1.1 got answer: digikala.com. -> [1.2.3.4, 1.2.3.5] 46.5ms'), null);
  assert.equal(read(p + 'DOH//1.1.1.1 got answer: none.com. -> [] 46.5ms <app/dns: record not found>'), null);
  assert.deepEqual(read(p + 'from 10.77.0.1:5 accepted tcp:1.2.3.5:443 [in -> direct]'), { host: 'digikala.com', route: 'direct' });
  assert.deepEqual(read(p + 'from 10.77.0.1:5 accepted tcp:9.9.9.9:443 [in >> proxy]'), { host: '9.9.9.9', route: 'proxy' });
});

test('unencrypted vless and trojan are marked, private addresses are not', () => {
  assert.equal(one(`vless://${ID}@a.com:80?type=ws`).warning, 'plain');
  assert.equal(one('trojan://p@a.com:80?security=none').warning, 'plain');
  assert.equal(one(`vless://${ID}@127.0.0.1:80?type=ws`).warning, undefined);
  assert.equal(one(`vless://${ID}@a.com:80?type=ws&encryption=mlkem768x25519plus.native.0rtt.x`).warning, undefined);
});
