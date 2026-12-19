import { clone, type Json, type Server } from './types.ts';

/** Decodes standard or URL-safe base64, with or without padding, as UTF-8. Returns null when it is not base64. */
export function b64decode(input: string): string | null {
  const s = input.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!s || /[^A-Za-z0-9+/]/.test(s) || s.length % 4 === 1) return null;
  try {
    const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
    return new TextDecoder('utf-8').decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Stable id, so a refreshed subscription keeps the selected server. */
export function hashId(s: string): string {
  let a = 0x811c9dc5;
  let b = 0x1000193;
  for (let i = 0; i < s.length; i++) {
    a = Math.imul(a ^ s.charCodeAt(i), 0x01000193);
    b = Math.imul(b + s.charCodeAt(i), 0x85ebca6b) ^ (b >>> 13);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':');

interface Parts {
  user: string;
  host: string;
  port: number;
  q: Record<string, string>;
  name: string;
}

/** Share links are not always valid URLs (raw emoji, unescaped passwords), so they are split by hand. */
function split(link: string): Parts | null {
  const body = link.slice(link.indexOf('://') + 3);
  const hash = body.indexOf('#');
  const name = hash >= 0 ? safeDecode(body.slice(hash + 1)).trim() : '';
  const main = hash >= 0 ? body.slice(0, hash) : body;
  const qm = main.indexOf('?');
  const auth = (qm >= 0 ? main.slice(0, qm) : main).replace(/\/+$/, '');
  const q: Record<string, string> = {};
  if (qm >= 0) {
    for (const pair of main.slice(qm + 1).split('&')) {
      const eq = pair.indexOf('=');
      if (eq > 0) q[safeDecode(pair.slice(0, eq))] = safeDecode(pair.slice(eq + 1));
    }
  }
  const at = auth.lastIndexOf('@');
  const hp = parseHostPort(auth.slice(at + 1));
  return hp && { user: at >= 0 ? safeDecode(auth.slice(0, at)) : '', ...hp, q, name };
}

function parseHostPort(s: string): { host: string; port: number } | null {
  const m = /^(?:\[([0-9a-fA-F:.]+)\]|([^:/\s]+)):(\d+)/.exec(s);
  if (!m) return null;
  const port = Number(m[3]);
  return port >= 1 && port <= 65535 ? { host: m[1] ?? m[2], port } : null;
}

const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);
const truthy = (s?: string) => s === '1' || s === 'true';
const parseJson = (s?: string | null): Json | undefined => {
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/** Drops undefined and empty-string members so the core sees only what the link set. */
function clean(o: Json): Json {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === '') delete o[k];
  return o;
}

/** Builds streamSettings from the query names shared by vless, trojan, ss and (normalised) vmess links. */
function stream(q: Record<string, string>, host: string, defSecurity = 'none'): Json {
  let net = (q.type || 'tcp').toLowerCase();
  if (net === 'raw') net = 'tcp';
  if (net === 'splithttp') net = 'xhttp';
  if (net === 'mkcp') net = 'kcp';
  const security = (q.security || defSecurity).toLowerCase();
  const ss: Json = { network: net, security };

  if (net === 'tcp' && q.headerType === 'http') {
    ss.tcpSettings = {
      header: {
        type: 'http',
        request: clean({ path: list(q.path) ?? ['/'], headers: q.host ? { Host: list(q.host) } : undefined }),
      },
    };
  } else if (net === 'ws') {
    ss.wsSettings = clean({ path: q.path || '/', host: q.host });
  } else if (net === 'httpupgrade') {
    ss.httpupgradeSettings = clean({ path: q.path || '/', host: q.host });
  } else if (net === 'xhttp') {
    ss.xhttpSettings = clean({ path: q.path || '/', host: q.host, mode: q.mode || 'auto', extra: parseJson(q.extra) });
  } else if (net === 'grpc') {
    ss.grpcSettings = clean({ serviceName: q.serviceName ?? q.path, authority: q.authority, multiMode: q.mode === 'multi' });
  } else if (net === 'kcp') {
    // Current cores moved the mKCP header and seed into finalmask.
    const udp: Json[] = [];
    if (q.headerType && q.headerType !== 'none') udp.push({ type: 'mkcp-legacy', settings: { header: q.headerType.replace('-video', '') } });
    udp.push({ type: 'mkcp-legacy', settings: clean({ value: q.seed }) });
    ss.kcpSettings = {};
    ss.finalmask = { udp };
  }

  const sni = q.sni || q.peer;
  if (security === 'tls') {
    ss.tlsSettings = clean({
      serverName: sni || q.host || host,
      fingerprint: q.fp || 'chrome',
      alpn: list(q.alpn),
      pinnedPeerCertSha256: q.pcs,
      verifyPeerCertByName: q.vcn,
      echConfigList: q.ech,
    });
  } else if (security === 'reality') {
    ss.realitySettings = clean({
      serverName: sni,
      fingerprint: q.fp || 'chrome',
      publicKey: q.pbk,
      shortId: q.sid,
      spiderX: q.spx,
      mldsa65Verify: q.pqv,
    });
  }
  const fm = parseJson(q.fm);
  if (fm) ss.finalmask = fm;
  return ss;
}

/** The core no longer accepts "skip certificate check", so such links only work with a valid certificate. */
const insecure = (q: Record<string, string>) =>
  (truthy(q.allowInsecure) || truthy(q.insecure) || truthy(q.allow_insecure)) && !q.pcs;

const isPrivateHost = (h: string) =>
  h === 'localhost' || /^(127|10)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^169\.254\.|^(::1$|f[cd]|fe80)/i.test(h);

/** The core refuses vless and trojan without any encryption on public addresses. */
function isPlain(o: Json, host: string): boolean {
  if (o.protocol !== 'vless' && o.protocol !== 'trojan') return false;
  const sec = o.streamSettings?.security;
  const enc = o.settings?.encryption ?? o.settings?.vnext?.[0]?.users?.[0]?.encryption;
  return (!sec || sec === 'none') && (!enc || enc === 'none') && !isPrivateHost(host);
}

function label(ss: Json | undefined): string {
  if (!ss) return '';
  const sec = ss.security && ss.security !== 'none' ? ss.security : '';
  const net = ss.network === 'raw' ? 'tcp' : ss.network === 'hysteria' ? '' : ss.network;
  return [net, sec].filter(Boolean).join(' · ');
}

function make(proto: string, p: { host: string; port: number; name: string }, outbound: Json, link: string, warn = false): Server {
  return clean({
    id: hashId(link.split('#')[0] + '#' + p.name),
    name: p.name || `${p.host}:${p.port}`,
    proto,
    address: p.host,
    port: p.port,
    transport: label(outbound.streamSettings),
    outbound,
    link,
    warning: isPlain(outbound, p.host) ? 'plain' : warn ? 'insecure' : undefined,
  }) as Server;
}

function vless(link: string): Server | null {
  const p = split(link);
  if (!p?.user) return null;
  return make('vless', p, {
    protocol: 'vless',
    settings: clean({ address: p.host, port: p.port, id: p.user, encryption: p.q.encryption || 'none', flow: p.q.flow }),
    streamSettings: stream(p.q, p.host),
  }, link, insecure(p.q));
}

function trojan(link: string): Server | null {
  const p = split(link);
  if (!p?.user) return null;
  return make('trojan', p, {
    protocol: 'trojan',
    settings: { address: p.host, port: p.port, password: p.user },
    streamSettings: stream(p.q, p.host, 'tls'),
  }, link, insecure(p.q));
}

function vmess(link: string): Server | null {
  const v = parseJson(b64decode(link.slice(8).split('#')[0]));
  if (!v?.add || !v.id) return null;
  const port = Number(v.port);
  if (!(port >= 1 && port <= 65535)) return null;
  const net = String(v.net || 'tcp').toLowerCase();
  const raw: Record<string, unknown> = {
    type: net,
    security: v.tls === 'tls' || v.tls === 'reality' ? v.tls : 'none',
    sni: v.sni,
    fp: v.fp,
    alpn: v.alpn,
    host: v.host,
    path: v.path,
    pbk: v.pbk,
    sid: v.sid,
    headerType: net === 'tcp' || net === 'kcp' ? v.type : '',
    mode: net === 'grpc' || (net === 'xhttp' && v.type !== 'none') ? v.type : '',
    seed: net === 'kcp' ? v.path : '',
    pcs: v.pcs,
    allowInsecure: v.allowInsecure ?? v.insecure,
  };
  const q: Record<string, string> = {};
  for (const k of Object.keys(raw)) q[k] = raw[k] == null ? '' : String(raw[k]);
  const host = String(v.add);
  return make('vmess', { host, port, name: String(v.ps || '').trim() }, {
    protocol: 'vmess',
    settings: { address: host, port, id: String(v.id), security: v.scy || 'auto' },
    streamSettings: stream(q, host),
  }, link, insecure(q));
}

function shadowsocks(link: string): Server | null {
  let p = split(link);
  if (!p?.user) {
    // Legacy form: the whole "method:pass@host:port" part is base64.
    const [main, tag = ''] = link.slice(5).split('#');
    const dec = b64decode(main.split('?')[0]);
    p = dec ? split('ss://' + dec + '#' + tag) : null;
    if (!p) return null;
  }
  const cred = p.user.includes(':') ? p.user : b64decode(p.user);
  const i = cred?.indexOf(':') ?? -1;
  // SIP003 plugins (obfs, v2ray-plugin) are separate programs the core cannot run.
  if (!cred || i < 1 || p.q.plugin) return null;
  const out: Json = {
    protocol: 'shadowsocks',
    settings: { address: p.host, port: p.port, method: cred.slice(0, i), password: cred.slice(i + 1) },
  };
  if (p.q.type || p.q.security) out.streamSettings = stream(p.q, p.host);
  return make('ss', p, out, link, insecure(p.q));
}

function hysteria2(link: string): Server | null {
  const p = split(link);
  if (!p) return null;
  const { q } = p;
  const obfs = q.obfs === 'salamander' ? { udp: [{ type: 'salamander', settings: { password: q['obfs-password'] ?? '' } }] } : undefined;
  return make('hysteria2', p, {
    protocol: 'hysteria',
    settings: { version: 2, address: p.host, port: p.port },
    streamSettings: clean({
      network: 'hysteria',
      security: 'tls',
      hysteriaSettings: { version: 2, auth: p.user },
      tlsSettings: clean({
        serverName: q.sni || p.host,
        alpn: ['h3'],
        pinnedPeerCertSha256: q.pinSHA256?.replace(/:/g, '').toLowerCase(),
      }),
      finalmask: obfs,
    }),
  }, link, insecure(q) && !q.pinSHA256);
}

const PARSERS: Record<string, (l: string) => Server | null> = {
  vless, trojan, vmess, ss: shadowsocks, hysteria2, hy2: hysteria2,
};

const CONTROL = new Set(['freedom', 'blackhole', 'dns', 'loopback']);

/** A full Xray JSON config, as some panels hand out: its first real outbound becomes the server. */
function fromXrayJson(c: Json, index: number): Server | null {
  const outs: Json[] = Array.isArray(c?.outbounds) ? c.outbounds : c?.protocol && c?.settings ? [c] : [];
  const o = outs.find((x) => x?.protocol && !CONTROL.has(x.protocol));
  if (!o) return null;
  const s = o.settings ?? {};
  const t = s.vnext?.[0] ?? s.servers?.[0] ?? s;
  if (!t.address || !t.port) return null;
  const outbound = clone(o);
  delete outbound.tag;
  delete outbound.sendThrough;
  delete outbound.proxySettings;
  // A helper outbound named here would not exist in our config.
  if (outbound.streamSettings?.sockopt?.dialerProxy) delete outbound.streamSettings.sockopt.dialerProxy;
  const tls = outbound.streamSettings?.tlsSettings;
  const warn = tls?.allowInsecure === true && !tls.pinnedPeerCertSha256;
  if (tls) delete tls.allowInsecure;
  const name = String(c.remarks ?? c.ps ?? `${t.address}:${t.port}`);
  const srv = make(o.protocol, { host: String(t.address), port: Number(t.port), name }, outbound, JSON.stringify(outbound) + index, warn);
  delete srv.link;
  return srv;
}

export interface ParseResult {
  servers: Server[];
  /** Lines that look like a config but could not be read. */
  failed: number;
  /** Subscription URLs found in the text. */
  urls: string[];
}

/** Reads anything a user may paste: links, a base64 list, Xray JSON, or subscription URLs. */
export function parseText(text: string, depth = 0): ParseResult {
  const res: ParseResult = { servers: [], failed: 0, urls: [] };
  const t = text.replace(/^\uFEFF/, '').trim();
  if (!t) return res;

  if (t[0] === '{' || t[0] === '[') {
    const j = parseJson(t);
    if (j) {
      (Array.isArray(j) ? j : [j]).forEach((c, i) => {
        const s = fromXrayJson(c, i);
        if (s) res.servers.push(s);
        else res.failed++;
      });
      return dedupe(res);
    }
  }
  if (!t.includes('://') && depth === 0) {
    const dec = b64decode(t)?.trim();
    if (dec && (dec.includes('://') || dec[0] === '{' || dec[0] === '[')) return parseText(dec, 1);
  }
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^([a-z0-9]+):\/\//i.exec(line);
    if (!m) {
      if (line && !line.startsWith('#') && !line.startsWith('//')) res.failed++;
      continue;
    }
    const scheme = m[1].toLowerCase();
    if (scheme === 'http' || scheme === 'https') {
      res.urls.push(line.split(/\s/)[0]);
      continue;
    }
    const s = PARSERS[scheme]?.(line);
    if (s) res.servers.push(s);
    else res.failed++;
  }
  return dedupe(res);
}

function dedupe(r: ParseResult): ParseResult {
  const seen = new Set<string>();
  r.servers = r.servers.filter((s) => !seen.has(s.id) && seen.add(s.id));
  return r;
}

/** Parses the `subscription-userinfo` header: upload=…; download=…; total=…; expire=… */
export function parseUserInfo(h?: string | null): { used?: number; total?: number; expire?: number } {
  if (!h) return {};
  const v: Record<string, number> = {};
  for (const part of h.split(';')) {
    const [k, n] = part.split('=').map((x) => x.trim());
    if (k && n && Number.isFinite(Number(n))) v[k.toLowerCase()] = Number(n);
  }
  return {
    used: v.upload != null || v.download != null ? (v.upload || 0) + (v.download || 0) : undefined,
    total: v.total || undefined,
    expire: v.expire || undefined,
  };
}
