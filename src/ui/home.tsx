import { ChevronLeft } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { Bytes } from './parts.tsx';
import { blocked, fa, latency, phase, selected, setKillSwitch, since, state, tab, toggle, traffic } from './store.ts';

const LABEL = { off: 'وصل نیست', connecting: 'در حال اتصال', on: 'وصل است', stopping: 'در حال قطع شدن' } as const;

function Timer() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((Date.now() - (since.value ?? Date.now())) / 1000));
  const two = (n: number) => fa(n).padStart(2, '۰');
  return <bdi dir="ltr" class="num">{`${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`}</bdi>;
}

function Detail() {
  if (phase.value === 'on') {
    const l = latency.value;
    return (
      <>
        <Timer />
        {l === 'wait' && <span>بررسی سرور…</span>}
        {typeof l === 'number' && <span>پینگ <span class="num">{fa(l)}</span></span>}
        {l === null && <span>سرور جواب نمی‌دهد</span>}
      </>
    );
  }
  if (phase.value === 'connecting') return <span>برای لغو دوباره بزنید</span>;
  if (phase.value === 'stopping') return <span>یک لحظه صبر کنید</span>;
  if (blocked.value) return <span>کیل سوییچ نمی‌گذارد IP اصلی شما لو برود</span>;
  return <span>{selected.value ? 'برای اتصال، کلید را بزنید' : 'اول یک سرور اضافه کنید'}</span>;
}

/** The busier the lane, the faster its dashes move. */
function flow(bytesPerSecond: number) {
  if (phase.value !== 'on' || bytesPerSecond < 500) return undefined;
  return { animationDuration: `${Math.max(0.35, 2.6 - Math.log10(bytesPerSecond) * 0.36).toFixed(2)}s` };
}

export function Home() {
  const on = phase.value === 'on';
  const shut = blocked.value && phase.value === 'off';
  const server = selected.value;
  const iran = state.value.settings.iranDirect;
  const t = traffic.value;
  const directFlow = flow((t?.direct.down ?? 0) + (t?.direct.up ?? 0));
  const vpnFlow = flow((t?.proxy.down ?? 0) + (t?.proxy.up ?? 0));

  return (
    <section class="home">
      <div class="flood" aria-hidden="true" />
      <div class="home-top">
        <button
          class="power"
          role="switch"
          aria-checked={on}
          aria-busy={phase.value === 'connecting' || phase.value === 'stopping'}
          aria-label={on ? 'قطع اتصال' : 'اتصال'}
          onClick={toggle}
        >
          <span class="power-thumb" />
        </button>
        <h1 class="status" aria-live="polite">{shut ? 'اینترنت بسته است' : LABEL[phase.value]}</h1>
        <p class="status-detail"><Detail /></p>
        {shut && <button class="btn btn-small unblock" onClick={() => setKillSwitch(false)}>خاموش کردن کیل سوییچ</button>}
      </div>

      <div class="fork" data-iran={iran || undefined}>
        <svg class="lanes" viewBox="0 0 400 100" preserveAspectRatio="none" aria-hidden="true">
          <path class="lane" d="M200 0V20C200 70 300 40 300 100" data-off={!iran || undefined} />
          <path class="lane" d="M200 0V20C200 70 100 40 100 100" />
          {iran && directFlow && <path class="lane-flow" style={directFlow} d="M200 0V20C200 70 300 40 300 100" />}
          {vpnFlow && <path class="lane-flow" style={vpnFlow} d="M200 0V20C200 70 100 40 100 100" />}
        </svg>
        <div class="end">
          <p class="end-name">سایت‌های ایرانی</p>
          <button class="end-via" onClick={() => (tab.value = 'routes')}>
            <span>{iran ? 'مستقیم' : 'از VPN'}</span>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <p class="end-rate">{on && iran && t ? <Bytes n={t.direct.down} perSecond /> : ' '}</p>
        </div>
        <div class="end">
          <p class="end-name">بقیه‌ی اینترنت</p>
          <button class="end-via" onClick={() => (tab.value = 'servers')}>
            <span>{server?.name ?? 'افزودن سرور'}</span>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <p class="end-rate">{on && t ? <Bytes n={t.proxy.down} perSecond /> : ' '}</p>
        </div>
      </div>

      <p class="totals">
        {on && t ? (
          <>
            مصرف این اتصال از سرور: <Bytes n={t.proxy.total} />
          </>
        ) : (
          ' '
        )}
      </p>
    </section>
  );
}
