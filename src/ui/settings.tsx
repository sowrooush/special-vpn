import type { Mode } from '../core/types.ts';
import { Switch } from './parts.tsx';
import { native } from './platform.ts';
import { errorText, lockdown, say, setKillSwitch, setting, state } from './store.ts';

const MODES: [Mode, string, string][] = [
  ['proxy', 'مرورگر و برنامه‌ها', 'مرورگرها و برنامه‌هایی که از پروکسی ویندوز استفاده می‌کنند. به دسترسی مدیر نیاز ندارد.'],
  ['tun', 'کل سیستم', 'همه چیز، از جمله بازی‌ها و ترمینال. ویندوز هنگام اتصال اجازه‌ی مدیر می‌خواهد.'],
];

export function Settings() {
  const s = state.value.settings;
  const windows = native.platform === 'windows';
  return (
    <section class="page">
      <header class="page-head"><h1>تنظیمات</h1></header>
      {windows && (
        <fieldset class="group modes">
          <legend>چه چیزهایی از VPN رد شوند؟</legend>
          <div class="list">
            {MODES.map(([id, title, hint]) => (
              <label class="row" key={id}>
                <span class="row-text">
                  <span class="row-title">{title}</span>
                  <span class="row-hint">{hint}</span>
                </span>
                <input type="radio" class="radio" name="mode" checked={(s.killSwitch ? 'tun' : s.mode) === id} disabled={s.killSwitch} onChange={() => setting('mode', id, true)} />
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <section class="group">
        <header class="group-head"><h2>کیل سوییچ</h2></header>
        <div class="list">
          <Switch
            label="بستن اینترنت بدون VPN"
            hint={
              windows
                ? 'از اولین اتصال به بعد، اگر VPN قطع شود، کار نکند یا برنامه بسته شود، اینترنت بسته می‌ماند تا IP اصلی شما لو نرود. همیشه با حالت «کل سیستم» کار می‌کند. با ری‌استارت ویندوز، تا اتصال بعدی اینترنت باز است.'
                : 'از اولین اتصال به بعد، اگر VPN قطع شود یا کار نکند، اینترنت بسته می‌ماند تا IP اصلی شما لو نرود.'
            }
            checked={s.killSwitch} onChange={setKillSwitch}
          />
          {s.killSwitch && (s.iranDirect || (!windows && s.excludedApps.length > 0)) && (
            <p class="row still">
              <span class="row-hint">
                {s.iranDirect ? 'سایت‌های ایرانی' : ''}
                {s.iranDirect && !windows ? ' و ' : ''}
                {windows ? '' : 'برنامه‌هایی که بیرون از VPN گذاشته‌اید'} مستقیم وصل می‌شوند و IP اصلی شما را می‌بینند. از صفحه‌ی «مسیرها» می‌توانید این را عوض کنید.
              </span>
            </p>
          )}
          {s.killSwitch && !windows && (
            <div class="row still">
              <span class="row-text">
                <span class="row-title">{lockdown.value ? 'قفل اندروید روشن است' : 'قفل اندروید را هم روشن کنید'}</span>
                <span class="row-hint">
                  {lockdown.value
                    ? 'اگر خود برنامه هم بسته شود، اینترنت بسته می‌ماند.'
                    : 'اگر گوشی خود برنامه را ببندد، فقط اندروید می‌تواند اینترنت را بسته نگه دارد. کنار Special VPN، «VPN همیشه روشن» و «مسدود کردن اتصال بدون VPN» را روشن کنید. بعد از آن، برنامه‌های بیرون از VPN اینترنت ندارند.'}
                </span>
              </span>
              {!lockdown.value && <button class="btn btn-small" onClick={() => native.openVpnSettings!().catch((e) => say(errorText(e), true))}>تنظیمات گوشی</button>}
            </div>
          )}
        </div>
      </section>
      <section class="group">
        <header class="group-head"><h2>اتصال</h2></header>
        <div class="list">
          <Switch label="انتخاب سریع‌ترین سرور" hint="پیش از هر اتصال، پینگ همه را می‌گیرد و با سریع‌ترین وصل می‌شود." checked={s.autoBest} onChange={(v) => setting('autoBest', v)} />
          <Switch label="اتصال هنگام باز شدن برنامه" checked={s.autoConnect} onChange={(v) => setting('autoConnect', v)} />
          {windows && (
            <Switch
              label="اجرا با روشن شدن ویندوز" hint="برنامه بی‌صدا کنار ساعت باز می‌شود." checked={s.autoStart}
              onChange={(v) => native.setAutoStart!(v).then(() => setting('autoStart', v), (e) => say(errorText(e), true))}
            />
          )}
        </div>
      </section>
    </section>
  );
}
