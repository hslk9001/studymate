import { useEffect, useMemo, useState, useCallback } from 'preact/hooks';
import { Db, loadLocalConfig, saveLocalConfig, type LocalConfig } from './db';
import { Ctx, type Tab, isOnline, deviceIcon } from './state';
import { type Command, type DeviceStatus, type Secrets, type Settings, emptyCommand } from './types';
import { Setup, FirstSettings } from './pages/Setup';
import { Dashboard } from './pages/Dashboard';
import { ScheduleEditor } from './pages/ScheduleEditor';
import { Review } from './pages/Review';
import { SettingsPage } from './pages/SettingsPage';
import { dateKey } from './util';

interface ToastMsg {
  id: number;
  msg: string;
  kind: 'ok' | 'err';
}

export function App() {
  const [cfg, setCfg] = useState<LocalConfig | null>(() => loadLocalConfig());
  const db = useMemo(() => (cfg ? new Db(cfg) : null), [cfg]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [settingsExists, setSettingsExists] = useState<boolean | null>(null);
  const [secrets, setSecrets] = useState<Secrets>({ claudeApiKey: '' });
  const [command, setCommand] = useState<Command>(emptyCommand());
  const [devices, setDevices] = useState<DeviceStatus[]>([]);
  const [tab, setTab] = useState<Tab>('today');
  const [focusDate, setFocusDate] = useState<string>(dateKey());
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [loadErr, setLoadErr] = useState('');
  const [, setTick] = useState(0);

  const toast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 6000 : 3000);
  }, []);

  const reloadSecrets = useCallback(async () => {
    if (db) setSecrets(await db.readSecrets());
  }, [db]);

  useEffect(() => {
    if (!db) return;
    setSettings(null);
    setSettingsExists(null);
    const u1 = db.watchSettings(
      (s, exists) => {
        setSettings(s);
        setSettingsExists(exists);
      },
      (e) => setLoadErr(e.message),
    );
    const u2 = db.watchCommand(setCommand);
    const u3 = db.watchDevices(setDevices);
    const u4 = db.watchSecrets(setSecrets);
    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [db]);

  // "n분 전" 같은 표시가 갱신되도록
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  const disconnect = useCallback(async () => {
    await db?.close();
    saveLocalConfig(null);
    setCfg(null);
  }, [db]);

  if (!cfg || !db) {
    return (
      <Setup
        onConnected={(c) => {
          saveLocalConfig(c);
          setCfg(c);
        }}
      />
    );
  }

  if (loadErr) {
    return (
      <div class="center-page">
        <div class="card">
          <h2>Firebase에 연결하지 못했어요</h2>
          <p class="muted">{loadErr}</p>
          <p>Firestore 보안 규칙을 README 안내대로 넣었는지 확인해 주세요.</p>
          <button class="btn" onClick={() => location.reload()}>
            다시 시도
          </button>{' '}
          <button class="btn ghost" onClick={disconnect}>
            연결 다시 설정
          </button>
        </div>
      </div>
    );
  }

  if (settingsExists === null || !settings) {
    return <div class="center-page muted">불러오는 중…</div>;
  }

  if (!settingsExists) {
    return <FirstSettings db={db} onCancel={disconnect} toast={toast} />;
  }

  const go = (t: Tab, opts?: { date?: string }) => {
    if (opts?.date) setFocusDate(opts.date);
    setTab(t);
    window.scrollTo(0, 0);
  };

  return (
    <Ctx.Provider value={{ db, settings, secrets, command, devices, reloadSecrets, toast, go }}>
      <div class="shell">
        <header class="topbar">
          <div class="brand">
            <span class="logo">📘</span> 스터디 매니저
          </div>
          <div class="status-pills">
            {devices.length === 0 && <div class="status-pill off">{settings.studentName} 기기 연결 안 됨</div>}
            {devices.map((d) => {
              const on = isOnline(d);
              return (
                <div key={d.id} class={`status-pill ${on ? (d.locked ? 'locked' : 'on') : 'off'}`} title={d.name}>
                  {deviceIcon(d)} {on ? (d.locked ? '잠김' : '사용 중') : '꺼짐'}
                </div>
              );
            })}
          </div>
        </header>
        <main class="content">
          {tab === 'today' && <Dashboard />}
          {tab === 'schedule' && <ScheduleEditor initialDate={focusDate} />}
          {tab === 'review' && <Review initialDate={focusDate} />}
          {tab === 'settings' && <SettingsPage onDisconnect={disconnect} />}
        </main>
        <nav class="tabbar">
          {(
            [
              ['today', '🏠', '오늘'],
              ['schedule', '🗓️', '일과표'],
              ['review', '📸', '제출물'],
              ['settings', '⚙️', '설정'],
            ] as const
          ).map(([t, icon, label]) => (
            <button key={t} class={`tab ${tab === t ? 'active' : ''}`} onClick={() => go(t)}>
              <span class="tab-icon">{icon}</span>
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div class="toasts">
          {toasts.map((t) => (
            <div key={t.id} class={`toast ${t.kind}`}>
              {t.msg}
            </div>
          ))}
        </div>
      </div>
    </Ctx.Provider>
  );
}
