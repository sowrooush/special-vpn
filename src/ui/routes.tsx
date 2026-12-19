import { X } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { normalizeDomain } from '../core/config.ts';
import type { AppInfo } from './native.ts';
import { ROUTE_NAME, Switch } from './parts.tsx';
import { native } from './platform.ts';
import { apply, fa, phase, say, setRule, setting, state, update, visits } from './store.ts';

function AddRule() {
  const [text, setText] = useState('');
  const [route, setRoute] = useState<'direct' | 'proxy'>('direct');
  function submit(e: Event) {
    e.preventDefault();
    const d = normalizeDomain(text);
    if (!d) return say('آدرس سایت درست نیست. مثلاً بنویسید example.com', true);
    setRule(d, route);
    setText('');
  }
  return (
    <form class="rule-form" onSubmit={submit}>
      <input type="text" dir="ltr" inputMode="url" autocapitalize="off" spellcheck={false} aria-label="آدرس سایت" placeholder="example.com" value={text} onInput={(e) => setText(e.currentTarget.value)} />
      <div class="segment" role="radiogroup" aria-label="مسیر این سایت">
        {(['direct', 'proxy'] as const).map((r) => (
          <label key={r}>
            <input type="radio" name="route" checked={route === r} onChange={() => setRoute(r)} />
            <span>{ROUTE_NAME[r]}</span>
          </label>
        ))}
      </div>
      <button class="btn btn-main" disabled={!text.trim()}>افزودن</button>
    </form>
  );
}

function Rules() {
  const { directDomains, proxyDomains } = state.value;
  const all = [...directDomains.map((d) => [d, 'direct'] as const), ...proxyDomains.map((d) => [d, 'proxy'] as const)];
  if (!all.length) return null;
  return (
    <ul class="list">
      {all.map(([d, r]) => (
        <li class="line" key={d}>
          <bdi dir="ltr" class="host">{d}</bdi>
          <span class="tag" data-route={r}>{ROUTE_NAME[r]}</span>
          <button class="icon-btn" aria-label={`حذف ${d}`} onClick={() => setRule(d, null)}><X size={18} /></button>
        </li>
      ))}
    </ul>
  );
}

function Live() {
  const on = phase.value === 'on';
  const bypass = native.platform === 'windows' && state.value.settings.mode === 'proxy' && state.value.settings.iranDirect;
  return (
    <section class="group">
      <header class="group-head"><h2>همین حالا</h2></header>
      <p class="lead">
        هر سایتی که باز می‌شود و مسیری که رفته است. با دکمه‌ی کنارش مسیرش را برای همیشه عوض کنید.
        {bypass && <> سایت‌های <bdi dir="ltr">.ir</bdi> در حالت «مرورگر و برنامه‌ها» اصلاً وارد برنامه نمی‌شوند، پس اینجا هم دیده نمی‌شوند.</>}
      </p>
      {!on || !visits.value.length ? (
        <p class="empty">{on ? 'هنوز سایتی باز نشده است.' : 'بعد از اتصال، سایت‌ها اینجا دیده می‌شوند.'}</p>
      ) : (
        <ul class="list">
          {visits.value.map((v) => {
            const d = normalizeDomain(v.host);
            const other = v.route === 'proxy' ? 'direct' : 'proxy';
            return (
              <li class="line" key={v.host}>
                <bdi dir="ltr" class="host">{v.host}</bdi>
                <span class="tag" data-route={v.route}>{ROUTE_NAME[v.route]}</span>
                {d && <button class="btn btn-small" onClick={() => setRule(d, other)}>{other === 'direct' ? 'همیشه مستقیم' : 'همیشه از VPN'}</button>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function Apps() {
  const [apps, setApps] = useState<AppInfo[] | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => void native.listApps!().then(setApps, () => setApps([])), []);
  const { excludedApps, excludeIranApps, iranDirect } = state.value.settings;
  const auto = excludeIranApps && iranDirect;
  const flip = (id: string) => {
    update((s) => {
      const x = s.settings.excludedApps;
      s.settings.excludedApps = x.includes(id) ? x.filter((a) => a !== id) : [...x, id];
    });
    apply();
  };
  const iranCount = apps?.filter((a) => a.iranian).length ?? 0;
  const shown = apps?.filter((a) => !(auto && a.iranian) && (a.name + a.id).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <section class="group">
      <header class="group-head"><h2>برنامه‌های گوشی</h2></header>
      <div class="list">
        <Switch
          label="برنامه‌های ایرانی بیرون از VPN" checked={excludeIranApps}
          hint={apps ? `${fa(iranCount)} برنامه‌ی ایرانی روی این گوشی پیدا شد، مثل همراه‌بانک‌ها.` : 'در حال خواندن برنامه‌ها…'}
          onChange={(v) => setting('excludeIranApps', v, true)}
        />
      </div>
      <p class="lead">هر برنامه‌ی دیگری را هم که نباید از VPN رد شود، اینجا علامت بزنید.</p>
      <input type="search" class="search" aria-label="جست‌وجوی برنامه" placeholder="جست‌وجوی برنامه" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
      <ul class="list">
        {shown?.map((a) => (
          <li key={a.id}>
            <label class="line app-line">
              {a.icon ? <img src={a.icon} width={32} height={32} alt="" loading="lazy" /> : <span class="app-blank" />}
              <span class="host">{a.name}</span>
              <input type="checkbox" class="check" checked={excludedApps.includes(a.id)} onChange={() => flip(a.id)} />
            </label>
          </li>
        ))}
      </ul>
      {shown && !shown.length && <p class="empty">برنامه‌ای با این نام پیدا نشد.</p>}
    </section>
  );
}

export function Routes() {
  const { iranDirect, blockAds } = state.value.settings;
  return (
    <section class="page">
      <header class="page-head"><h1>مسیرها</h1></header>
      <div class="list">
        <Switch
          label="سایت‌های ایرانی بدون VPN" checked={iranDirect} onChange={(v) => setting('iranDirect', v, true)}
          hint={<>همه‌ی دامنه‌های <bdi dir="ltr">.ir</bdi>، سایت‌های ایرانی با دامنه‌های دیگر مثل دیجی‌کالا و آپارات، و هر سروری که داخل ایران است.</>}
        />
        <Switch label="مسدود کردن تبلیغات" checked={blockAds} onChange={(v) => setting('blockAds', v, true)} hint="سایت‌های شناخته‌شده‌ی تبلیغاتی باز نمی‌شوند." />
      </div>
      <section class="group">
        <header class="group-head"><h2>سایت‌های دلخواه</h2></header>
        <p class="lead">این‌ها از همه‌ی قانون‌های دیگر جلوترند و زیردامنه‌ها را هم شامل می‌شوند.</p>
        <AddRule />
        <Rules />
      </section>
      <Live />
      {native.listApps && native.platform === 'android' && <Apps />}
    </section>
  );
}
