import { useEffect, useMemo, useState, useCallback } from 'preact/hooks';
import {
  Hub,
  loadHubConfig,
  saveHubConfig,
  loadLocalConfig,
  saveLocalConfig,
  loadSelectedPerson,
  saveSelectedPerson,
  migrateLegacy,
  type HubConfig,
} from './db';
import { Ctx, type Tab, isOnline } from './state';
import { DeviceIcon, Icon, type IconName } from './icons';
import {
  type Command,
  type DeviceStatus,
  type GlobalSettings,
  type Person,
  type Question,
  type Secrets,
  type Settings,
  emptyCommand,
  defaultGlobal,
  PERSON_KIND_LABEL,
} from './types';
import { Setup, FirstPerson } from './pages/Setup';
import { Dashboard } from './pages/Dashboard';
import { Report } from './pages/Report';
import { ScheduleEditor } from './pages/ScheduleEditor';
import { Review } from './pages/Review';
import { SettingsPage } from './pages/SettingsPage';
import { People } from './pages/People';
import { Qna } from './pages/Qna';
import { dateKey } from './util';
import { setAiUsageListener } from './ai';
import { othersAttention, usePeopleGlance, type Glance } from './glance';

interface ToastMsg {
  id: number;
  msg: string;
  kind: 'ok' | 'err';
}
type Toast = (msg: string, kind?: 'ok' | 'err') => void;

export function App() {
  const [cfg, setCfg] = useState<HubConfig | null>(() => loadHubConfig());
  const [migrateErr, setMigrateErr] = useState('');
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const legacy = useMemo(() => (cfg ? null : loadLocalConfig()), [cfg]);

  const toast = useCallback<Toast>((msg, kind = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'err' ? 6000 : 3000);
  }, []);

  // 예전 버전(동생 한 명)에서 쓰던 연결을 사람 목록으로 옮긴다. 동생 기기는 그대로 둬도 된다.
  const runMigrate = useCallback(async () => {
    if (!legacy) return;
    setMigrateErr('');
    try {
      const h = await migrateLegacy(legacy);
      saveHubConfig(h);
      saveSelectedPerson(legacy.fid);
      saveLocalConfig(null);
      setCfg(h);
    } catch (e) {
      setMigrateErr((e as Error).message || String(e));
    }
  }, [legacy]);
  useEffect(() => {
    if (legacy) void runMigrate();
  }, [legacy, runMigrate]);

  const toastView = (
    <div class="toasts">
      {toasts.map((t) => (
        <div key={t.id} class={`toast ${t.kind}`}>
          {t.msg}
        </div>
      ))}
    </div>
  );

  if (!cfg && legacy) {
    return (
      <div class="center-page">
        <div class="card">
          {migrateErr ? (
            <>
              <h2>새 버전으로 옮기지 못했어요</h2>
              <p class="muted">{migrateErr}</p>
              <button class="btn primary" onClick={runMigrate}>
                다시 시도
              </button>
            </>
          ) : (
            <p class="muted">새 버전(사람 목록)으로 옮기는 중… 동생 기기는 다시 연결할 필요 없어요.</p>
          )}
        </div>
      </div>
    );
  }

  if (!cfg) {
    return (
      <>
        <Setup
          toast={toast}
          onReady={(h, personId) => {
            saveHubConfig(h);
            if (personId) saveSelectedPerson(personId);
            setCfg(h);
          }}
        />
        {toastView}
      </>
    );
  }

  return (
    <>
      <HubShell
        key={cfg.hubId}
        cfg={cfg}
        toast={toast}
        onDisconnect={() => {
          saveHubConfig(null);
          setCfg(null);
        }}
      />
      {toastView}
    </>
  );
}

function HubShell({ cfg, toast, onDisconnect }: { cfg: HubConfig; toast: Toast; onDisconnect: () => void }) {
  const hub = useMemo(() => new Hub(cfg), [cfg]);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [global, setGlobal] = useState<GlobalSettings>(defaultGlobal());
  const [hubSecrets, setHubSecrets] = useState<Secrets>({ claudeApiKey: '' });
  const [selected, setSelected] = useState(loadSelectedPerson());
  // 사람을 바꾸면서 열 화면 (예: 새 사람 추가 → 그 사람의 기기 연결)
  const [nav, setNav] = useState<{ tab: Tab; section?: string }>({ tab: 'today' });
  const [loadErr, setLoadErr] = useState('');

  useEffect(() => {
    const u1 = hub.watchPeople(
      (list) => setPeople(list),
      (e) => setLoadErr(e.message),
    );
    const u2 = hub.watchGlobal(setGlobal);
    const u3 = hub.watchSecrets(setHubSecrets);
    return () => {
      u1();
      u2();
      u3();
      void hub.close();
    };
  }, [hub]);

  const selectPerson = useCallback((id: string, open?: { tab: Tab; section?: string }) => {
    saveSelectedPerson(id);
    setNav(open ?? { tab: 'today' });
    setSelected(id);
  }, []);

  const disconnect = useCallback(async () => {
    await hub.close().catch(() => {});
    onDisconnect();
  }, [hub, onDisconnect]);
  const glance = usePeopleGlance(hub, people ?? [], selected);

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
  if (!people) return <div class="center-page muted">불러오는 중…</div>;
  if (people.length === 0) {
    return <FirstPerson hub={hub} global={global} toast={toast} onAdded={(id) => selectPerson(id, { tab: 'settings', section: 'devices' })} onCancel={disconnect} />;
  }
  const person = people.find((p) => p.id === selected) ?? people[0];
  return (
    <PersonView
      key={person.id}
      hub={hub}
      people={people}
      glance={glance}
      person={person}
      global={global}
      hubSecrets={hubSecrets}
      toast={toast}
      selectPerson={selectPerson}
      disconnect={disconnect}
      nav={nav}
    />
  );
}

function PersonView(p: {
  hub: Hub;
  people: Person[];
  glance: Map<string, Glance>;
  person: Person;
  global: GlobalSettings;
  hubSecrets: Secrets;
  toast: Toast;
  selectPerson: (id: string, open?: { tab: Tab; section?: string }) => void;
  disconnect: () => void;
  nav: { tab: Tab; section?: string };
}) {
  const { hub, person, people, toast, glance } = p;
  const othersN = othersAttention(glance, person.id);
  const db = useMemo(() => hub.person(person.id), [hub, person.id]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [secrets, setSecrets] = useState<Secrets>({ claudeApiKey: '' });
  const [command, setCommand] = useState<Command>(emptyCommand());
  const [devices, setDevices] = useState<DeviceStatus[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [tab, setTab] = useState<Tab>(p.nav.tab);
  const [section, setSection] = useState(p.nav.section ?? '');
  const [focusDate, setFocusDate] = useState<string>(dateKey());
  const [menu, setMenu] = useState(false);
  const [, setTick] = useState(0);

  const reloadSecrets = useCallback(async () => {
    setSecrets(await db.readSecrets());
  }, [db]);

  useEffect(() => {
    const u1 = db.watchSettings(
      (s, exists) => {
        setSettings(s);
        // 설정이 아직 없는 공간(예전 데이터 일부 등): 공통 설정만이라도 채워 둔다
        if (!exists) void hub.pushGlobal(person.id).catch(() => {});
      },
      (e) => toast(e.message, 'err'),
    );
    const u2 = db.watchCommand(setCommand);
    const u3 = db.watchDevices(setDevices);
    const u4 = db.watchSecrets(setSecrets);
    const u5 = db.watchQuestions(setQuestions);
    return () => {
      u1();
      u2();
      u3();
      u4();
      u5();
    };
  }, [db, hub, person.id, toast]);

  // 형이 이 사람 일로 AI를 부르면 (일과표 읽기, 퀴즈 만들기, 답변 초안) 이 사람 공간에 사용량을 남긴다
  useEffect(() => {
    setAiUsageListener((u) => void db.addUsage(u, 'manager', 'manager').catch(() => {}));
    return () => setAiUsageListener(null);
  }, [db]);

  // "n분 전" 같은 표시가 갱신되도록
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  if (!settings) return <div class="center-page muted">불러오는 중…</div>;

  const go = (t: Tab, opts?: { date?: string; section?: string }) => {
    if (opts?.date) setFocusDate(opts.date);
    setSection(opts?.section ?? '');
    setTab(t);
    setMenu(false);
    window.scrollTo(0, 0);
  };
  const openQs = questions.filter((q) => q.status === 'open').length;

  return (
    <Ctx.Provider
      value={{
        hub,
        people,
        global: p.global,
        hubSecrets: p.hubSecrets,
        person,
        db,
        settings,
        secrets,
        command,
        devices,
        questions,
        reloadSecrets,
        toast,
        go,
        selectPerson: p.selectPerson,
        disconnect: p.disconnect,
      }}
    >
      <div class="shell">
        <header class="topbar">
          <div class="brand">
            <span class="logo">
              <Icon name="mark" size={20} />
            </span>
            <button class="person-switch" onClick={() => setMenu(!menu)} aria-haspopup="menu" aria-expanded={menu}>
              <b>{person.name}</b> <span class="muted small">{PERSON_KIND_LABEL[person.kind]}</span> <Icon name="chevD" size={14} />
              {othersN > 0 && (
                <span class="badge" title="다른 사람에게 답할 질문·확인할 인증이 있어요">
                  {othersN}
                </span>
              )}
            </button>
          </div>
          <div class="status-pills">
            {devices.length === 0 && <div class="status-pill off">기기 연결 안 됨</div>}
            {devices.map((d) => {
              const on = isOnline(d);
              return (
                <div key={d.id} class={`status-pill ${on ? (d.locked ? 'locked' : 'on') : 'off'}`} title={d.name}>
                  <DeviceIcon d={d} size={15} /> {on ? (d.locked ? '잠김' : '사용 중') : '꺼짐'}
                </div>
              );
            })}
          </div>
          {menu && (
            <div class="person-menu" role="menu">
              {people.map((x) => (
                <button
                  key={x.id}
                  role="menuitem"
                  class={x.id === person.id ? 'on' : ''}
                  onClick={() => {
                    setMenu(false);
                    if (x.id !== person.id) p.selectPerson(x.id);
                  }}
                >
                  <span class="pm-name">
                    {glance.get(x.id)?.online && <span class="pm-dot" title="기기 켜져 있음" />}
                    {x.name} <span class="muted small">{PERSON_KIND_LABEL[x.kind]}</span>
                  </span>
                  {glance.has(x.id) && <GlanceChips g={glance.get(x.id)!} />}
                </button>
              ))}
              <hr />
              <button role="menuitem" class="pm-manage" onClick={() => go('people')}>
                <Icon name="users" size={18} /> 사람 관리 · 추가
              </button>
            </div>
          )}
        </header>
        <main class="content" onClick={() => menu && setMenu(false)}>
          {tab === 'today' && <Dashboard />}
          {tab === 'schedule' && <ScheduleEditor initialDate={focusDate} />}
          {tab === 'review' && <Review initialDate={focusDate} />}
          {tab === 'qna' && <Qna />}
          {tab === 'report' && <Report />}
          {tab === 'settings' && <SettingsPage initialSection={section} />}
          {tab === 'people' && <People />}
        </main>
        <nav class="tabbar">
          {(
            [
              ['today', 'home', '오늘'],
              ['schedule', 'calendar', '일과표'],
              ['review', 'photo', '제출물'],
              ['qna', 'help', '질문'],
              ['report', 'chart', '리포트'],
              ['settings', 'settings', '설정'],
            ] as const satisfies readonly (readonly [Tab, IconName, string])[]
          ).map(([t, icon, label]) => (
            <button key={t} class={`tab ${tab === t ? 'active' : ''}`} onClick={() => go(t)}>
              <span class="tab-icon">
                <Icon name={icon} size={22} />
                {t === 'qna' && openQs > 0 && <span class="badge">{openQs}</span>}
              </span>
              <span>{label}</span>
            </button>
          ))}
        </nav>
      </div>
    </Ctx.Provider>
  );
}

/** 사람 고르기 메뉴의 한 줄 요약 */
function GlanceChips({ g }: { g: Glance }) {
  return (
    <span class="pm-chips">
      {g.need > 0 && <span class={`chip ${g.done === g.need ? 'ok' : ''}`}>인증 {g.done}/{g.need}</span>}
      {g.open > 0 && <span class="chip warn">질문 {g.open}</span>}
      {g.escalated > 0 && <span class="chip bad">확인 {g.escalated}</span>}
      {g.locked && <span class="chip bad">잠김</span>}
    </span>
  );
}
