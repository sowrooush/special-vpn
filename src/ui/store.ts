import { computed, signal } from '@preact/signals';
import { buildConfig } from '../core/config.ts';
import { hashId, parseText, parseUserInfo } from '../core/links.ts';
import { clone, defaultState, type Server, type Settings, type State, type Subscription } from '../core/types.ts';
import type { Events } from './native.ts';
import { native } from './platform.ts';

export type Phase = 'off' | 'connecting' | 'on' | 'stopping';

export const state = signal<State>(defaultState());
export const ready = signal(false);
export const phase = signal<Phase>('off');
export const since = signal<number | undefined>(undefined);
/** The kill switch is holding the internet shut. */
export const blocked = signal(false);
export const lockdown = signal<boolean | undefined>(undefined);
export const activeId = signal<string | undefined>(undefined);
export const traffic = signal<Events['traffic'] | null>(null);
export const pings = signal<Record<string, number | null | 'wait'>>({});
export const latency = signal<number | null | 'wait' | undefined>(undefined);
export const refreshing = signal<string[]>([]);
export const notice = signal<{ text: string; bad?: boolean; id: number } | null>(null);
export const tab = signal<'home' | 'servers' | 'routes' | 'settings'>('home');

export interface Visit {
  host: string;
  route: 'proxy' | 'direct' | 'block';
  count: number;
}
export const visits = signal<Visit[]>([]);

export const selected = computed(() => state.value.servers.find((s) => s.id === state.value.selectedId) ?? state.value.servers.find(usable));
export const usable = (s: Server) => s.warning !== 'plain';

const ERRORS: Record<string, string> = {
  'core-failed': 'این کانفیگ اجرا نشد. یک سرور دیگر را امتحان کنید یا کانفیگ را از پنل دوباره بگیرید.',
  'core-timeout': 'موتور برنامه به‌موقع بالا نیامد. دوباره وصل شوید.',
  'core-missing': 'فایل xray.exe پیدا نشد یا اجرا نشد. شاید آنتی‌ویروس آن را حذف کرده باشد؛ برنامه را دوباره نصب کنید.',
  'core-lost': 'اتصال ناگهان قطع شد. دوباره وصل شوید.',
  'need-admin': 'حالت «کل سیستم» به دسترسی مدیر نیاز دارد.',
  'admin-declined': 'دسترسی مدیر داده نشد. بدون آن، حالت «مرورگر و برنامه‌ها» کار می‌کند.',
  'vpn-denied': 'اجازه‌ی ساخت VPN داده نشد. دوباره وصل شوید و در پیام اندروید «تأیید» را بزنید.',
  'vpn-blocked': 'اندروید بدون پرسیدن، اجازه‌ی VPN را رد کرد. در تنظیمات VPN گوشی، گزینه‌ی «همیشه روشن» را برای VPN دیگر خاموش کنید و دوباره وصل شوید.',
  'vpn-failed': 'اندروید اتصال VPN را نساخت. اگر VPN دیگری روشن است، اول آن را خاموش کنید.',
  'vpn-revoked': 'اندروید این VPN را قطع کرد؛ شاید VPN دیگری روشن شده است. کیل سوییچ هم دیگر فعال نیست.',
  'block-failed': 'ویندوز کیل سوییچ را اجرا نکرد، برای همین اتصال برقرار نشد.',
  'bad-url': 'این آدرس درست نیست. لینک ساب باید با https:// یا http:// شروع شود.',
  'too-big': 'پاسخ این آدرس خیلی بزرگ است و لینک ساب به نظر نمی‌رسد.',
};

export function errorText(e: unknown): string {
  const code = e instanceof Error ? e.message : String(e);
  const http = /^http-(\d+)$/.exec(code);
  if (http) return `پنل خطای ${fa(Number(http[1]))} داد. لینک ساب را بررسی کنید.`;
  return ERRORS[code.split(':')[0]] ?? 'ارتباط برقرار نشد. اینترنت و آدرس را بررسی کنید.';
}

export const fa = (n: number, digits = 0) => n.toLocaleString('fa-IR', { maximumFractionDigits: digits, useGrouping: false });

let noticeId = 0;
export function say(text: string, bad = false) {
  const id = ++noticeId;
  notice.value = { text, bad, id };
  setTimeout(() => notice.value?.id === id && (notice.value = null), bad ? 7000 : 3000);
}

// ---- saving ------------------------------------------------------------------

let saveTimer: ReturnType<typeof setTimeout>;
export function update(change: (s: State) => void) {
  const next = clone(state.value);
  change(next);
  state.value = next;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => native.save(JSON.stringify(next)).catch(() => say('ذخیره‌ی تغییرات انجام نشد.', true)), 200);
}

// ---- connection --------------------------------------------------------------

const modeNow = () => (native.platform === 'android' || state.value.settings.killSwitch ? 'tun' : state.value.settings.mode);

async function startWith(server: Server) {
  const s = state.value;
  const mode = modeNow();
  await native.start({
    server,
    mode,
    stateJson: JSON.stringify(s),
    ...(native.platform === 'android'
      ? {
          config: buildConfig(server, s, { platform: 'android', mode, directDns: ['@dns@'], accessLog: '@log@' }),
          excludedApps: s.settings.excludedApps,
          excludeIranApps: s.settings.iranDirect && s.settings.excludeIranApps,
          killSwitch: s.settings.killSwitch,
        }
      : {}),
  });
}

/** Only the newest connect or disconnect may change what the screen shows. */
let turn = 0;

export async function connect(server?: Server) {
  const mine = ++turn;
  let target = server ?? selected.value;
  if (!target) {
    tab.value = 'servers';
    say('اول یک سرور اضافه کنید.');
    return;
  }
  if (!usable(target)) {
    say('این کانفیگ رمزنگاری ندارد و هسته آن را قبول نمی‌کند. از پنل TLS یا Reality را روشن کنید.', true);
    return;
  }
  phase.value = 'connecting';
  latency.value = undefined;
  traffic.value = null;
  visits.value = [];
  try {
    if (!server && state.value.settings.autoBest && state.value.servers.length > 1) {
      await pingAll();
      if (mine !== turn) return;
      target = fastest() ?? target;
      update((s) => void (s.selectedId = target!.id));
    }
    await startWith(target);
  } catch (e) {
    if (mine !== turn) return;
    phase.value = 'off';
    if (e instanceof Error && e.message === 'need-admin' && native.restartAsAdmin) {
      try {
        await native.restartAsAdmin();
      } catch (e2) {
        say(errorText(e2), true);
      }
      return;
    }
    say(errorText(e), true);
  }
}

export async function disconnect() {
  turn++;
  phase.value = 'stopping';
  try {
    await native.stop();
  } finally {
    if (phase.value === 'stopping') phase.value = 'off';
  }
}

export async function setKillSwitch(on: boolean) {
  try {
    await native.setKillSwitch(on);
  } catch (e) {
    say(errorText(e), true);
    state.value = { ...state.value }; // puts the switch back where it was
    return;
  }
  update((s) => void (s.settings.killSwitch = on));
  // On Windows it decides between the two modes as well.
  if (native.platform === 'windows') apply();
}

export const toggle = () => (phase.value === 'off' ? connect() : phase.value === 'stopping' ? undefined : disconnect());

async function measure() {
  const mine = turn;
  const at = since.value;
  latency.value = 'wait';
  let ms: number | null = null;
  // One lost attempt, such as during a network switch, says nothing about the server.
  for (let i = 0; i < 3 && ms === null; i++) {
    if (i) await new Promise((r) => setTimeout(r, 1500));
    ms = await native.check().catch(() => null);
    if (mine !== turn || phase.value !== 'on' || since.value !== at) return;
  }
  latency.value = ms;
  if (ms === null) say('وصل شد، ولی این سرور جواب نمی‌دهد. سرور دیگری را انتخاب کنید.', true);
}

let applyTimer: ReturnType<typeof setTimeout>;
/** Rules and modes are read by the core at start, so a change while connected restarts it. */
export function apply() {
  clearTimeout(applyTimer);
  if (phase.value !== 'on') return;
  applyTimer = setTimeout(() => phase.value === 'on' && connect(state.value.servers.find((s) => s.id === activeId.value)), 700);
}

export function choose(server: Server) {
  if (!usable(server)) {
    say('این کانفیگ رمزنگاری ندارد و هسته آن را قبول نمی‌کند. از پنل TLS یا Reality را روشن کنید.', true);
    return;
  }
  update((s) => void (s.selectedId = server.id));
  if (phase.value === 'on' || phase.value === 'connecting') connect(server);
}

// ---- servers -------------------------------------------------------------------

export function fastest(): Server | undefined {
  const p = pings.value;
  return state.value.servers
    .filter((s) => typeof p[s.id] === 'number')
    .sort((a, b) => (p[a.id] as number) - (p[b.id] as number))[0];
}

export async function pingAll(list = state.value.servers.filter(usable)) {
  pings.value = { ...pings.value, ...Object.fromEntries(list.map((s) => [s.id, 'wait' as const])) };
  try {
    await native.ping(list);
  } catch {
    say('اندازه‌گیری پینگ انجام نشد.', true);
  }
  const left = { ...pings.value };
  for (const s of list) if (left[s.id] === 'wait') left[s.id] = null;
  pings.value = left;
}

/** `profile-title` is either plain text or "base64:…". */
function subTitle(raw: string | null, url: string): string {
  const b = raw?.startsWith('base64:') ? raw.slice(7) : null;
  if (b) {
    try {
      return new TextDecoder().decode(Uint8Array.from(atob(b), (c) => c.charCodeAt(0)));
    } catch {
      // Falls through to the host name.
    }
  }
  return (!b && raw?.trim()) || new URL(url).hostname;
}

export async function refreshSub(sub: Subscription, quiet = false): Promise<boolean> {
  if (refreshing.value.includes(sub.id)) return false;
  refreshing.value = [...refreshing.value, sub.id];
  try {
    const { body, userInfo, title } = await native.fetchSub(sub.url);
    const { servers } = parseText(body);
    if (!servers.length) {
      const text = 'در این ساب کانفیگی پیدا نشد.';
      update((s) => void s.subs.filter((x) => x.id === sub.id).forEach((x) => (x.error = text)));
      if (!quiet) say(text, true);
      return false;
    }
    update((s) => {
      const i = s.subs.findIndex((x) => x.id === sub.id);
      if (i < 0) return; // deleted while it was loading
      s.subs[i] = { id: sub.id, url: sub.url, name: subTitle(title, sub.url), updatedAt: Date.now(), ...parseUserInfo(userInfo) };
      const fresh = servers.map((x) => ({ ...x, id: hashId(sub.id + x.id), subId: sub.id }));
      const old = s.servers.find((x) => x.id === s.selectedId);
      s.servers = [...s.servers.filter((x) => x.subId !== sub.id), ...fresh];
      // Panels often rotate keys, which changes the id: keep the choice by name.
      if (old && !s.servers.some((x) => x.id === s.selectedId)) s.selectedId = fresh.find((x) => x.name === old.name)?.id;
    });
    return true;
  } catch (e) {
    const text = errorText(e);
    update((s) => void s.subs.filter((x) => x.id === sub.id).forEach((x) => (x.error = text)));
    if (!quiet) say(text, true);
    return false;
  } finally {
    refreshing.value = refreshing.value.filter((x) => x !== sub.id);
  }
}

/** Takes anything pasted or scanned. Returns true when something was added. */
export async function addText(text: string): Promise<boolean> {
  const { servers, urls, failed } = parseText(text);
  if (!servers.length && !urls.length) {
    say(text.trim() ? 'کانفیگ یا لینک سابی در این متن پیدا نشد.' : 'چیزی برای اضافه کردن نیست.', true);
    return false;
  }
  if (servers.length) {
    const have = new Set(state.value.servers.map((s) => s.id));
    const fresh = servers.filter((s) => !have.has(s.id));
    update((s) => {
      s.servers.push(...fresh);
      s.selectedId ??= fresh.find(usable)?.id;
    });
    if (fresh.length) pingAll(fresh.filter(usable));
    say(
      !fresh.length
        ? 'این کانفیگ از قبل در فهرست هست.'
        : `${fa(fresh.length)} سرور اضافه شد.` + (failed ? ` ${fa(failed)} خط خوانده نشد.` : ''),
    );
  }
  for (const url of urls) {
    let sub = state.value.subs.find((x) => x.url === url);
    const known = !!sub;
    if (!sub) {
      sub = { id: hashId(url), url, name: new URL(url).hostname };
      update((s) => void s.subs.push(sub!));
    }
    const ok = await refreshSub(sub);
    if (ok) {
      const mine = state.value.servers.filter((s) => s.subId === sub!.id);
      if (!state.value.servers.some((s) => s.id === state.value.selectedId)) update((s) => void (s.selectedId = mine.find(usable)?.id));
      say(`${fa(mine.length)} سرور از ساب ${known ? 'به‌روز' : 'اضافه'} شد.`);
      pingAll(mine.filter(usable));
    } else if (!known) {
      update((s) => void (s.subs = s.subs.filter((x) => x.id !== sub!.id)));
      return false;
    }
  }
  return true;
}

export function removeServer(id: string) {
  if (activeId.value === id && phase.value === 'on') disconnect();
  update((s) => {
    s.servers = s.servers.filter((x) => x.id !== id);
    if (s.selectedId === id) s.selectedId = undefined;
  });
}

export function removeSub(id: string) {
  if (phase.value === 'on' && state.value.servers.find((s) => s.id === activeId.value)?.subId === id) disconnect();
  update((s) => {
    s.subs = s.subs.filter((x) => x.id !== id);
    s.servers = s.servers.filter((x) => x.subId !== id);
    if (!s.servers.some((x) => x.id === s.selectedId)) s.selectedId = undefined;
  });
}

// ---- routes ----------------------------------------------------------------------

export function setRule(domain: string, route: 'direct' | 'proxy' | null) {
  update((s) => {
    s.directDomains = s.directDomains.filter((d) => d !== domain);
    s.proxyDomains = s.proxyDomains.filter((d) => d !== domain);
    if (route === 'direct') s.directDomains.unshift(domain);
    if (route === 'proxy') s.proxyDomains.unshift(domain);
  });
  apply();
}

export function setting<K extends keyof Settings>(key: K, value: Settings[K], reconnect = false) {
  update((s) => void (s.settings[key] = value));
  if (reconnect) apply();
}

// ---- start -----------------------------------------------------------------------

const REFRESH_EVERY = 6 * 3600e3;
const refreshStale = () => {
  for (const sub of state.value.subs) if (Date.now() - (sub.updatedAt ?? 0) > REFRESH_EVERY) refreshSub(sub, true);
};

function onStatus(e: Events['status']) {
  blocked.value = !!e.blocked;
  lockdown.value = e.lockdown;
  if (e.running) {
    phase.value = 'on';
    since.value = e.since;
    activeId.value = e.serverId;
    measure();
  } else {
    // While switching servers the old core's "stopped" must not flash the screen off.
    if (phase.value !== 'connecting' || e.error) phase.value = 'off';
    since.value = undefined;
    activeId.value = undefined;
    traffic.value = null;
    latency.value = undefined;
  }
  if (e.error) say(errorText(new Error(e.error)), true);
}

export async function init() {
  // Android's back button: to the home tab first, then out.
  window.__back = () => tab.value !== 'home' && ((tab.value = 'home'), true);
  native.on('status', onStatus);
  native.on('traffic', (t) => (traffic.value = t));
  native.on('ping', (p) => (pings.value = { ...pings.value, [p.id]: p.ms }));
  native.on('command', () => toggle());
  native.on('access', (list) => {
    const next = [...visits.value];
    for (const a of list) {
      const i = next.findIndex((v) => v.host === a.host);
      const count = i >= 0 ? next.splice(i, 1)[0].count + 1 : 1;
      next.unshift({ ...a, count });
    }
    visits.value = next.slice(0, 80);
  });

  try {
    const raw = await native.load();
    if (raw) {
      const d = defaultState();
      const saved = JSON.parse(raw) as State;
      state.value = { ...d, ...saved, settings: { ...d.settings, ...saved.settings } };
    }
  } catch {
    say('اطلاعات ذخیره‌شده خوانده نشد.', true);
  }
  ready.value = true;

  const st = await native.status().catch((): Events['status'] => ({ running: false }));
  blocked.value = !!st.blocked;
  lockdown.value = st.lockdown;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) native.status().then((s) => (lockdown.value = s.lockdown), () => {});
  });
  if (st.running) onStatus(st);
  else if ((await native.wantsConnect?.().catch(() => false)) || (state.value.settings.autoConnect && selected.value)) connect();
  refreshStale();
  setInterval(refreshStale, 1800e3);
}
