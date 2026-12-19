import { Activity, House, Server as ServerIcon, SlidersHorizontal } from 'lucide-preact';
import { render } from 'preact';
import { Home } from './home.tsx';
import { Routes } from './routes.tsx';
import { Servers } from './servers.tsx';
import { Settings } from './settings.tsx';
import { native } from './platform.ts';
import { blocked, init, notice, phase, ready, tab } from './store.ts';

const TABS = [
  ['home', 'خانه', House],
  ['servers', 'سرورها', ServerIcon],
  ['routes', 'مسیرها', Activity],
  ['settings', 'تنظیمات', SlidersHorizontal],
] as const;

function App() {
  if (!ready.value) return null;
  const t = tab.value;
  return (
    <div class="shell" data-phase={phase.value} data-blocked={(blocked.value && phase.value === 'off') || undefined} data-tab={t} data-platform={native.platform}>
      <div class="drag" aria-hidden="true" />
      <nav class="nav" aria-label="بخش‌های برنامه">
        <p class="brand" dir="ltr">Special VPN</p>
        {TABS.map(([id, label, Icon]) => (
          <button key={id} class="nav-item" aria-current={t === id ? 'page' : undefined} onClick={() => (tab.value = id)}>
            <Icon size={21} strokeWidth={1.75} aria-hidden="true" />
            <span>{label}</span>
          </button>
        ))}
      </nav>
      <main class="main">
        {t === 'home' && <Home />}
        {t === 'servers' && <Servers />}
        {t === 'routes' && <Routes />}
        {t === 'settings' && <Settings />}
      </main>
      <div class="notice-area" role="status" aria-live="polite">
        {notice.value && (
          <p key={notice.value.id} class="notice" data-bad={notice.value.bad || undefined}>
            {notice.value.text}
          </p>
        )}
      </div>
    </div>
  );
}

render(<App />, document.getElementById('app')!);
init();
