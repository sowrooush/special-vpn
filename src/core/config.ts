import { isIp } from './links.ts';
import { clone, type Json, type Mode, type Server, type State } from './types.ts';

export interface BuildOptions {
  platform: 'windows' | 'android';
  mode: Mode;
  /** Local HTTP+SOCKS port (Windows, proxy mode). */
  port?: number;
  /** Local port for traffic counters (Windows). */
  metricsPort?: number;
  /** DNS servers of the real network, for Iranian names. */
  directDns?: string[];
  accessLog?: string;
}

const PRIVATE = [
  '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.168.0.0/16',
  '224.0.0.0/4', '::1/128', 'fc00::/7', 'fe80::/10',
];

/** The .ir zone, its Persian twin (.ایران), and the list of Iranian sites on other zones. */
export const IRAN_DOMAINS = ['domain:ir', 'domain:xn--mgba3a4f16a', 'geosite:ir'];
/** The resolver address the tunnel announces. Matches addDnsServer in TunnelService.java. */
const TUN_DNS = '10.77.0.2';
const IRAN_ZONES = ['ir', 'xn--mgba3a4f16a'];

/** Turns whatever the user typed (URL, wildcard, Persian domain) into a bare host, or null. */
export function normalizeDomain(input: string): string | null {
  let s = input.trim().toLowerCase().replace(/^\*?\.+/, '');
  if (!s || /\s/.test(s)) return null;
  try {
    s = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(s) ? s : 'http://' + s).hostname;
  } catch {
    return null;
  }
  s = s.replace(/^www\./, '').replace(/\.$/, '');
  if (isIp(s)) return s.replace(/^\[|\]$/g, '');
  return /^([a-z0-9_-]+\.)+[a-z0-9-]+$/.test(s) ? s : null;
}

const asDomains = (entries: string[]) => entries.filter((d) => !isIp(d)).map((d) => 'domain:' + d);

function userRules(tag: string, entries: string[]): Json[] {
  const domain = asDomains(entries);
  const ip = entries.filter(isIp);
  return [
    ...(domain.length ? [{ domain, outboundTag: tag }] : []),
    ...(ip.length ? [{ ip, outboundTag: tag }] : []),
  ];
}

export function buildConfig(server: Server, state: State, opt: BuildOptions): Json {
  const { iranDirect, blockAds } = state.settings;
  const tun = opt.mode === 'tun';
  const proxy = { ...clone(server.outbound), tag: 'proxy' };

  // In whole-device mode the core itself must look up the server's name outside the tunnel.
  const ownDns = tun && !isIp(server.address);
  if (ownDns) {
    proxy.streamSettings ??= {};
    proxy.streamSettings.sockopt = { ...proxy.streamSettings.sockopt, domainStrategy: 'UseIP' };
  }

  const viaVpn = asDomains(state.proxyDomains);
  const directNames = [
    ...(ownDns ? ['full:' + server.address] : []),
    ...asDomains(state.directDomains),
    ...(iranDirect ? IRAN_DOMAINS : []),
  ];
  const remote = (address: string, extra = {}) => ({ address, tag: 'dns-remote', timeoutMs: 3000, ...extra });
  const dns: Json[] = [];
  // Servers are tried in order, so names forced through the VPN come before the Iranian list.
  if (viaVpn.length) dns.push(remote('https://1.1.1.1/dns-query', { domains: viaVpn, skipFallback: true }));
  if (directNames.length) {
    for (const address of opt.directDns?.length ? opt.directDns : ['localhost'])
      dns.push({ address, domains: directNames, skipFallback: true, tag: 'dns-direct' });
  }
  dns.push(remote('https://1.1.1.1/dns-query'), remote('https://8.8.8.8/dns-query'));

  const rules: Json[] = [
    { inboundTag: ['dns-remote'], outboundTag: 'proxy' },
    { inboundTag: ['dns-direct'], outboundTag: 'direct' },
  ];
  if (tun) {
    rules.push({ inboundTag: ['in'], port: '53', outboundTag: 'dns-out' });
    // Nothing but DNS lives at the tunnel's address; a quick refusal makes "private DNS" fall back at once.
    rules.push({ ip: [TUN_DNS], outboundTag: 'block' });
    // Our own latency tests must measure the server, not a tunnel inside the tunnel.
    if (opt.platform === 'windows') rules.push({ process: ['xray.exe'], outboundTag: 'direct' });
  }
  rules.push(...userRules('proxy', state.proxyDomains), ...userRules('direct', state.directDomains));
  rules.push({ ip: PRIVATE, outboundTag: 'direct' });
  if (blockAds) rules.push({ domain: ['geosite:category-ads-all'], outboundTag: 'block' });
  if (iranDirect) {
    rules.push({ domain: IRAN_DOMAINS, outboundTag: 'direct' });
    rules.push({ ip: ['geoip:ir'], outboundTag: 'direct' });
  }
  // No catch-all rule here: it would match before the IP lookup of IPIfNonMatch.
  // Unmatched traffic goes to the first outbound, which is the server.

  const sniffing = { enabled: true, destOverride: ['http', 'tls', 'quic'], routeOnly: !tun };
  let inbound: Json;
  if (tun && opt.platform === 'windows') {
    inbound = {
      tag: 'in', port: 0, protocol: 'tun', sniffing,
      settings: {
        name: 'SpecialVPN', mtu: 1500,
        gateway: ['10.77.0.1/30', 'fd77::1/126'],
        dns: [TUN_DNS],
        autoSystemRoutingTable: ['0.0.0.0/0', '::/0'],
        autoSystemWfpBlockLeak: ['dns', 'misconfigtun'],
      },
    };
  } else if (tun) {
    inbound = { tag: 'in', port: 0, protocol: 'tun', sniffing, settings: { name: 'tun0', mtu: 1500 } };
  } else {
    inbound = { tag: 'in', listen: '127.0.0.1', port: opt.port, protocol: 'mixed', sniffing, settings: { udp: true } };
  }

  const config: Json = {
    // A tunnel only sees IP addresses; the answered lookups give accessReader the names.
    log: { loglevel: 'warning', ...(tun ? { dnsLog: true } : {}), ...(opt.accessLog ? { access: opt.accessLog } : {}) },
    // Both resolvers are asked at once, so one that hangs does not delay every new site.
    dns: { servers: dns, queryStrategy: 'UseIPv4', enableParallelQuery: true },
    inbounds: [inbound],
    outbounds: [
      proxy,
      { tag: 'direct', protocol: 'freedom', settings: tun ? { domainStrategy: 'UseIP' } : {} },
      { tag: 'block', protocol: 'blackhole', settings: {} },
      ...(tun ? [{ tag: 'dns-out', protocol: 'dns', settings: {} }] : []),
    ],
    routing: { domainStrategy: 'IPIfNonMatch', rules },
    stats: {},
    policy: { system: { statsOutboundUplink: true, statsOutboundDownlink: true } },
  };
  if (opt.metricsPort) config.metrics = { tag: 'metrics', listen: `127.0.0.1:${opt.metricsPort}` };
  return config;
}

/** One core with one local port per server, so all servers are measured at once. */
export function buildProbeConfig(servers: Server[], ports: number[]): Json {
  return {
    log: { loglevel: 'none', access: 'none' },
    inbounds: servers.map((_, i) => ({ tag: 'i' + i, listen: '127.0.0.1', port: ports[i], protocol: 'http', settings: {} })),
    outbounds: servers.map((s, i) => ({ ...clone(s.outbound), tag: 'o' + i })),
    routing: { rules: servers.map((_, i) => ({ inboundTag: ['i' + i], outboundTag: 'o' + i })) },
  };
}

/** Sites Windows should never hand to the app at all (system-proxy mode). */
export function systemBypass(state: State): string[] {
  const out = ['<local>', 'localhost', '127.*', '10.*', '192.168.*', '169.254.*'];
  for (let i = 16; i < 32; i++) out.push(`172.${i}.*`);
  const inZone = (zone: string) => (d: string) => d === zone || d.endsWith('.' + zone);
  // Windows has no "except" list, so a zone with a site forced through the VPN is left to the core's rules.
  const zones = state.settings.iranDirect ? IRAN_ZONES.filter((z) => !state.proxyDomains.some(inZone(z))) : [];
  out.push(...zones.map((z) => '*.' + z));
  for (const d of state.directDomains) {
    if (state.proxyDomains.some(inZone(d))) continue;
    out.push(d, ...(isIp(d) ? [] : ['*.' + d]));
  }
  return out;
}

export interface Access {
  host: string;
  route: 'proxy' | 'direct' | 'block';
}

/** Small page used to measure delay. */
export const TEST_URL = 'http://cp.cloudflare.com/generate_204';
const TEST_HOST = new URL(TEST_URL).host;

/** Reads one line of the core's access log. The app's own lookups and delay checks are left out. */
export function parseAccess(line: string): Access | null {
  const m = /accepted (?:(?:tcp|udp):)?(?:https?:\/\/|\/\/)?(\[[^\]]+\]|[^\s:/]+)\S* \[in (?:->|>>) (proxy|direct|block)\]/.exec(line);
  const host = m?.[1].replace(/^\[|\]$/g, '');
  return host && host !== TEST_HOST ? { host, route: m![2] as Access['route'] } : null;
}

/** Like parseAccess, but remembers the core's lookups so that a bare IP address gets its site's name back. */
export function accessReader(): (line: string) => Access | null {
  const names = new Map<string, string>();
  return (line) => {
    const dns = / (\S+?)\.? -> \[([^\]]+)\]/.exec(line);
    if (dns) {
      for (const ip of dns[2].split(/[,\s]+/)) {
        names.delete(ip); // the newest name goes to the end
        names.set(ip, dns[1]);
      }
      for (const old of names.keys()) {
        if (names.size <= 3000) break;
        names.delete(old);
      }
      return null;
    }
    const a = parseAccess(line);
    return a && { ...a, host: names.get(a.host) ?? a.host };
  };
}
