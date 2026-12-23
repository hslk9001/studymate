import { useEffect, useMemo, useRef, useState, useCallback } from 'preact/hooks';
import {
  Hub,
  loadHubConfig,
  saveHubConfig,
  loadLocalConfig,
  saveLocalConfig,
  loadSelectedPerson,
  saveSelectedPerson,
  migrateLegacy,
  setSpaceClaimer,
  type HubConfig,
} from './db';
import { isPassKey, isService } from './service';
import { disablePush, pushOnHere, syncPush } from './push';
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
import { dateKey, koError } from './util';
import { hasUnsaved, leaveOk } from './unsaved';
import { Loading, Toasts } from './components';
import { setAiUsageListener } from './ai';
import { othersAttention, usePeopleGlance, type Glance } from './glance';

// 서비스 모드: 새 공간에 쓰기 전에 로그인한 선생님을 주인으로 등록한다
if (isService())
  setSpaceClaimer(async (fids, hubId) => {
    const a = await import('./auth');
    await a.claimSpaces(a.bakedFirebase()!, fids, hubId);
  });

interface ToastMsg {
  id: number;
  msg: string;
  err: boolean;
}
type Toast = (msg: string, kind?: 'ok' | 'err') => void;

export function App() {
  const [cfg, setCfg] = useState<HubConfig | null>(() => loadHubConfig());
  const [migrateErr, setMigrateErr] = useState('');
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [skipLegacy, setSkipLegacy] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const legacy = useMemo(() => (cfg || skipLegacy ? null : loadLocalConfig()), [cfg, skipLegacy]);

  const toast = useCallback<Toast>((msg, kind = 'ok') => {
    const id = Date.now() + Math.random();
    const err = kind === 'err';
    const text = err ? koError(msg) : msg;
    setToasts((t) => [...t.filter((x) => x.msg !== text).slice(-2), { id, msg: text, err }]); // 화면을 가리지 않게 최대 3개, 같은 말은 한 번만
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), err ? 6000 : 3000);
  }, []);

  // 예전 버전(학생 한 명)에서 쓰던 연결을 사람 목록으로 옮긴다. 학생 기기는 그대로 둬도 된다.
  const runMigrate = useCallback(async (signIn = false) => {
    if (!legacy) return;
    setMigrating(true);
    try {
      if (isService()) {
        const a = await import('./auth');
        const c = a.bakedFirebase()!;
        const u = (await a.currentUser(c)) ?? (signIn ? await a.googleSignIn(c) : null);
        if (!u) return setMigrateErr('이 기기에 예전 연결이 남아 있어요. 구글로 로그인하면 이어서 쓸 수 있어요.');
        // 이미 만든 공간이 있으면 또 만들지 않고 고르게 한다. 예전 연결 정보는 지우지 않는다
        if ((await a.readLinks(c, u.uid)).hubs.length) return setSkipLegacy(true);
      }
      const h = await migrateLegacy(legacy);
      saveHubConfig(h);
      saveSelectedPerson(legacy.fid);
      saveLocalConfig(null);
      setCfg(h);
    } catch (e) {
      setMigrateErr(koError(e));
    } finally {
      setMigrating(false);
    }
  }, [legacy]);
  useEffect(() => {
    if (legacy) void runMigrate();
  }, [legacy, runMigrate]);

  const toastView = <Toasts list={toasts} />;

  if (!cfg && legacy) {
    return (
      <main class="center-page">
        <div class="card">
          {migrateErr ? (
            <>
              <h2>{isService() ? '구글로 로그인해 주세요' : '새 버전으로 옮기지 못했어요'}</h2>
              <p class="muted">{migrateErr}</p>
              <div class="row">
                <button class="btn primary" disabled={migrating} onClick={() => runMigrate(true)}>
                  {migrating ? '확인 중…' : isService() ? '구글로 로그인' : '다시 시도'}
                </button>
                <button class="btn ghost" disabled={migrating} onClick={() => setSkipLegacy(true)}>
                  처음 화면으로
                </button>
              </div>
            </>
          ) : (
            <p class="muted">새 버전(사람 목록)으로 옮기는 중… 학생 기기는 다시 연결할 필요 없어요.</p>
          )}
        </div>
      </main>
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

  const onDisconnect = async () => {
    // 구글 계정도 같이 로그아웃해야 다음에 다른 계정을 고를 수 있다
    if (isService()) await import('./auth').then((a) => a.googleSignOut(a.bakedFirebase()!)).catch(() => {});
    saveHubConfig(null);
    history.replaceState(null, '', location.pathname + location.search); // 다음에 들어오면 첫 화면부터
    setCfg(null);
  };
  return (
    <>
      {isService() ? (
        <ServiceGate key={cfg.hubId} cfg={cfg} onDisconnect={onDisconnect}>
          <HubShell key={cfg.hubId} cfg={cfg} toast={toast} onDisconnect={onDisconnect} />
        </ServiceGate>
      ) : (
        <HubShell key={cfg.hubId} cfg={cfg} toast={toast} onDisconnect={onDisconnect} />
      )}
      {toastView}
    </>
  );
}

/**
 * 서비스 모드: 구글 로그인을 확인하고, 이 선생님 공간과 학생 공간들에 주인(config/meta)을 적는다.
 * 예전부터 쓰던 공간(진짜 키가 들어 있음)은 서버 주소·통행 키로 바꾼다.
 */
function ServiceGate({ cfg, onDisconnect, children }: { cfg: HubConfig; onDisconnect: () => void; children: preact.ComponentChildren }) {
  const [state, setState] = useState<'check' | 'login' | 'fail' | 'ready' | 'blocked' | 'closed'>('check');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const prepare = useCallback(async () => {
    const a = await import('./auth');
    const c = a.bakedFirebase()!;
    const u = await a.currentUser(c);
    if (!u) return setState('login');
    const no = await a.isBlocked(c, u.uid, cfg.hubId);
    if (no) return setState(no);
    const hub = new Hub(cfg);
    try {
      await hub.syncBlocked();
      const people = await hub.readPeople();
      await a.claimSpaces(c, [cfg.hubId, ...people.map((p) => p.id)], cfg.hubId);
      const sec = await hub.readSecrets();
      const g = await hub.readGlobal();
      if (!isPassKey(sec.claudeApiKey) || !g.aiBase) await hub.saveGlobal(g);
      const links = await a.readLinks(c, u.uid);
      if (!links.hubs.some((h) => h.hubId === cfg.hubId)) await a.linkHub(c, u.uid, cfg.hubId, `${g.managerName}의 학생들`);
    } finally {
      await hub.close();
    }
    setState('ready');
  }, [cfg]);

  useEffect(() => {
    prepare().catch((e) => {
      setErr(koError(e));
      setState('fail');
    });
  }, [prepare]);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setErr('');
    try {
      await f();
    } catch (e) {
      setErr(koError(e));
    } finally {
      setBusy(false);
    }
  };
  const signIn = () =>
    run(async () => {
      const a = await import('./auth');
      await a.googleSignIn(a.bakedFirebase()!);
      await prepare();
    });

  // 쓰는 중에 운영자가 내보내면 바로 화면을 닫는다
  useEffect(() => {
    if (state !== 'ready') return;
    let off = () => {};
    let live = true;
    void (async () => {
      const a = await import('./auth');
      const c = a.bakedFirebase()!;
      const u = await a.currentUser(c);
      if (live && u) off = a.watchBlocked(c, u.uid, cfg.hubId, () => setState('blocked'));
    })();
    return () => {
      live = false;
      off();
    };
  }, [state, cfg]);

  const leave = () => {
    if (cfg.key && !confirm('이 기기에 있는 암호화 키가 지워져요. 복구 비밀번호를 저장해 두지 않았다면 학생 기록을 다시 열 수 없어요. 나갈까요?')) return;
    onDisconnect();
  };

  if (state === 'ready') return <>{children}</>;
  if (state === 'closed') return <HubClosed onLeave={onDisconnect} />;
  if (state === 'blocked')
    return (
      <main class="center-page">
        <div class="card">
          <h2>이용이 중지됐어요</h2>
          <p class="muted">운영자가 이 계정의 이용을 중지했어요. 학생 기기의 연결도 끊겼어요. 자세한 것은 운영자에게 물어봐 주세요.</p>
          <div class="row">
            <button class="btn" onClick={() => location.reload()}>
              다시 확인
            </button>
            <button class="btn ghost" onClick={leave}>
              로그아웃
            </button>
          </div>
        </div>
      </main>
    );
  if (state === 'check') return <Loading text="확인 중…" />;
  const fail = state === 'fail';
  return (
    <main class="center-page">
      <div class="card">
        <h2>{fail ? '연결하지 못했어요' : '구글로 로그인해 주세요'}</h2>
        {!fail && <p class="muted">선생님 계정으로 로그인해야 학생 공간을 쓸 수 있어요.</p>}
        {err && <div class="alert err">{err}</div>}
        <div class="row wrap">
          {fail && (
            <button class="btn primary" disabled={busy} onClick={() => run(prepare)}>
              {busy ? '확인 중…' : '다시 시도'}
            </button>
          )}
          <button class={`btn ${fail ? '' : 'primary'}`} disabled={busy} onClick={signIn}>
            {fail ? '다른 계정으로 로그인' : busy ? '로그인하는 중…' : '구글로 로그인'}
          </button>
          <button class="btn ghost" onClick={leave}>
            처음으로
          </button>
        </div>
      </div>
    </main>
  );
}

/** 다른 기기에서 매니저 코드를 새로 만들었거나 계정을 지웠다 */
function HubClosed({ onLeave }: { onLeave: () => void }) {
  return (
    <main class="center-page">
      <div class="card">
        <h2>이 기기의 연결이 끊겼어요</h2>
        <p class="muted">선생님이 매니저 코드를 새로 만들었거나 계정을 지웠어요. 내 계정이면 구글로 다시 로그인하고, 함께 관리하던 기기면 새 매니저 코드를 받아 주세요.</p>
        <button class="btn primary" onClick={onLeave}>
          처음으로
        </button>
      </div>
    </main>
  );
}

function HubShell({ cfg, toast, onDisconnect }: { cfg: HubConfig; toast: Toast; onDisconnect: () => void }) {
  const hub = useMemo(() => new Hub(cfg), [cfg]);
  const [people, setPeople] = useState<Person[] | null>(null);
  const [gone, setGone] = useState(false);
  const [global, setGlobal] = useState<GlobalSettings>(defaultGlobal());
  const [hubSecrets, setHubSecrets] = useState<Secrets>({ claudeApiKey: '' });
  const [selected, setSelected] = useState(loadSelectedPerson());
  // 사람을 바꾸면서 열 화면 (예: 새 사람 추가 → 그 사람의 기기 연결)
  const [nav, setNav] = useState<Nav | null>(null);
  const [loadErr, setLoadErr] = useState('');

  useEffect(() => {
    const u1 = hub.watchPeople(
      (list, exists) => {
        setPeople(list);
        setGone(isService() && !exists && !hub.db.wiped);
      },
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

  const selectPerson = useCallback((id: string, open?: Nav) => {
    if (!leaveOk()) return;
    saveSelectedPerson(id);
    setNav(open ?? { tab: 'today' });
    setSelected(id);
  }, []);

  const disconnect = useCallback(async () => {
    let ask = isService()
      ? '로그아웃할까요? 학생 기록은 지워지지 않아요. 구글로 다시 로그인하면 돌아올 수 있어요.'
      : '이 기기에서 매니저 연결을 끊을까요? 데이터는 지워지지 않아요. 매니저 코드나 구글 계정으로 다시 들어올 수 있어요.';
    if (hub.cfg.key) {
      // 키가 이 기기에만 있으면, 지운 다음에는 아무도 기록을 못 연다
      const fb = { projectId: hub.cfg.projectId, apiKey: hub.cfg.apiKey };
      const saved = await import('./auth')
        .then(async (a) => {
          const u = await a.currentUser(fb);
          return !!u && (await a.readLinks(fb, u.uid)).hubs.some((h) => h.hubId === hub.cfg.hubId && h.wk);
        })
        .catch(() => null);
      ask = saved
        ? ask + ' (복구 비밀번호가 필요해요)'
        : (saved === null ? '인터넷이 끊겨서 복구 비밀번호가 저장돼 있는지 확인하지 못했어요. 저장돼 있지 않은데' : '복구 비밀번호가 저장돼 있지 않아요.') + ' 지금 나가면 다른 기기에 연결해 둔 것이 없는 한 학생 기록을 다시 열 수 없어요. 먼저 「사람 관리 → 구글 계정」에서 복구 비밀번호를 저장해 주세요. 그래도 나갈까요?';
    }
    if (!confirm(ask)) return;
    if (pushOnHere()) await disablePush(hub, people ?? []).catch(() => {});
    await hub.close().catch(() => {});
    onDisconnect();
  }, [hub, people, onDisconnect]);
  const glance = usePeopleGlance(hub, people ?? []);
  // 하루 지난 사진 지우기: 앱을 열 때 사람마다 한 번 (실패해도 다음에 다시)
  const pruned = useRef(new Set<string>());
  useEffect(() => {
    for (const p of people ?? []) {
      if (pruned.current.has(p.id)) continue;
      pruned.current.add(p.id);
      void hub.person(p.id).prunePhotos().catch(() => {});
    }
  }, [hub, people]);
  // 서비스 모드: 운영자가 고른 AI 를 따르고, 총괄 페이지에 보일 이름표를 올리고, 내보낸 학생을 목록에서 뺀다
  useEffect(() => (isService() ? hub.watchServiceAi((ai) => void hub.applyServiceAi(ai).catch(() => {})) : undefined), [hub]);
  useEffect(() => {
    if (!isService() || !people) return;
    void hub.saveRoster().catch(() => {});
    return hub.watchBlocked(people, () => void hub.syncBlocked().catch(() => {}));
  }, [hub, people, global.managerName]);
  // 자체 푸시: 이 기기가 받고 있으면 새로 추가한 학생 공간에도 등록
  useEffect(() => {
    if (people?.length) void syncPush(hub, people).catch(() => {});
  }, [hub, people]);

  if (loadErr) {
    return (
      <main class="center-page">
        <div class="card">
          <h2>{isService() ? '학생 목록을 열지 못했어요' : 'Firebase에 연결하지 못했어요'}</h2>
          <p class="muted">{koError(loadErr)}</p>
          {!isService() && <p>Firestore 보안 규칙을 README 안내대로 넣었는지 확인해 주세요.</p>}
          <button class="btn" onClick={() => location.reload()}>
            다시 시도
          </button>{' '}
          <button class="btn ghost" onClick={disconnect}>
            연결 다시 설정
          </button>
        </div>
      </main>
    );
  }
  if (!people) return <Loading />;
  if (gone) return <HubClosed onLeave={onDisconnect} />;
  if (people.length === 0) {
    if (hub.db.wiped) return <Loading />; // 이 기기에서 지우거나 옮기는 중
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

type Nav = { tab: Tab; section?: string };
type Route = { tab: Tab; date: string; section: string };

const TABS: [Tab, IconName, string][] = [
  ['today', 'home', '오늘'],
  ['schedule', 'calendar', '일과표'],
  ['review', 'photo', '제출물'],
  ['qna', 'help', '질문'],
  ['report', 'chart', '리포트'],
  ['settings', 'settings', '설정'],
];

/** 주소 뒤 #탭/날짜, #settings/칸: 새로고침이나 뒤로 가기를 해도 보던 화면이 나온다. 날짜가 없으면 오늘 */
function readRoute(): Route {
  const [t, arg = ''] = location.hash.slice(1).split('/');
  const isDate = /^\d{4}-\d{2}-\d{2}$/.test(arg);
  return { tab: t === 'people' ? t : (TABS.find(([x]) => x === t)?.[0] ?? 'today'), date: isDate ? arg : dateKey(), section: isDate ? '' : arg };
}
const routeHash = (r: Route) => `#${r.tab}${r.section ? `/${r.section}` : r.date !== dateKey() ? `/${r.date}` : ''}`;

function PersonView(p: {
  hub: Hub;
  people: Person[];
  glance: Map<string, Glance>;
  person: Person;
  global: GlobalSettings;
  hubSecrets: Secrets;
  toast: Toast;
  selectPerson: (id: string, open?: Nav) => void;
  disconnect: () => void;
  nav: Nav | null;
}) {
  const { hub, person, people, toast, glance } = p;
  const othersN = othersAttention(glance, person.id);
  const db = useMemo(() => hub.person(person.id), [hub, person.id]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [secrets, setSecrets] = useState<Secrets>({ claudeApiKey: '' });
  const [command, setCommand] = useState<Command>(emptyCommand());
  const [devices, setDevices] = useState<DeviceStatus[]>([]);
  const [questions, setQuestions] = useState<Question[]>([]);
  const today = dateKey();
  const [route, setRoute] = useState<Route>(() => (p.nav ? { date: today, section: '', ...p.nav } : readRoute()));
  const { tab } = route;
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

  // 선생님이 이 사람 일로 AI를 부르면 (일과표 읽기, 퀴즈 만들기, 답변 초안) 이 사람 공간에 사용량을 남긴다
  useEffect(() => {
    setAiUsageListener((u) => void db.addUsage(u, 'manager', 'manager').catch(() => {}));
    return () => setAiUsageListener(null);
  }, [db]);

  // "n분 전" 같은 표시가 갱신되도록
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 20_000);
    return () => clearInterval(t);
  }, []);

  // 뒤로 가기·앞으로 가기
  const cur = useRef(route);
  cur.current = route;
  useEffect(() => {
    history.replaceState(null, '', routeHash(cur.current));
    const back = () => {
      if (!leaveOk()) return history.pushState(null, '', routeHash(cur.current));
      setMenu(false);
      setRoute(readRoute());
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);
  // 켜 둔 채 자정이 지나면 「오늘」도 넘어간다 (쓰던 것이 있으면 그대로 둔다)
  const wasToday = useRef(today);
  useEffect(() => {
    const old = wasToday.current;
    wasToday.current = today;
    if (old !== today && !hasUnsaved()) setRoute((r) => (r.date === old ? { ...r, date: today } : r));
  }, [today]);
  useEffect(() => {
    document.title = `${tab === 'people' ? '사람 관리' : TABS.find(([t]) => t === tab)![2]} · ${person.name}`;
    return () => void (document.title = '스터디 매니저');
  }, [tab, person.name]);
  // 사람 메뉴는 바깥을 누르거나 Esc 로 닫는다
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('.person-menu, .person-switch')) setMenu(false);
    };
    window.addEventListener('keydown', close);
    window.addEventListener('click', close);
    return () => {
      window.removeEventListener('keydown', close);
      window.removeEventListener('click', close);
    };
  }, [menu]);

  if (!settings) return <Loading />;

  const go = (t: Tab, opts?: { date?: string; section?: string }) => {
    const next: Route = { tab: t, date: opts?.date ?? today, section: opts?.section ?? '' };
    setMenu(false);
    if (routeHash(next) !== routeHash(route)) {
      if (!leaveOk()) return;
      history.pushState(null, '', routeHash(next));
      setRoute(next);
    }
    window.scrollTo(0, 0);
  };
  const openQs = questions.filter((q) => q.status === 'open').length;
  // 맨 위 줄에는 잠긴 기기, 켜진 기기부터
  const rank = (d: DeviceStatus) => (isOnline(d) ? (d.locked ? 0 : 1) : 2);
  const pills = [...devices].sort((a, b) => rank(a) - rank(b));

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
            {pills.slice(0, pills.length > 3 ? 2 : 3).map((d) => {
              const on = isOnline(d);
              return (
                <div key={d.id} class={`status-pill ${on ? (d.locked ? 'locked' : 'on') : 'off'}`} title={d.name}>
                  <DeviceIcon d={d} size={15} /> {on ? (d.locked ? '잠김' : '사용 중') : '꺼짐'}
                </div>
              );
            })}
            {pills.length > 3 && (
              <div class="status-pill off" title={pills.slice(2).map((d) => d.name).join(', ')}>
                외 {pills.length - 2}대
              </div>
            )}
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
              {isService() && (
                <button role="menuitem" class="pm-manage" onClick={p.disconnect}>
                  <Icon name="logout" size={18} /> 로그아웃
                </button>
              )}
            </div>
          )}
        </header>
        <main class="content">
          {tab === 'today' && <Dashboard />}
          {tab === 'schedule' && <ScheduleEditor key={route.date} date={route.date} />}
          {tab === 'review' && <Review key={route.date} date={route.date} />}
          {tab === 'qna' && <Qna />}
          {tab === 'report' && <Report date={route.date} />}
          {tab === 'settings' && <SettingsPage section={route.section} />}
          {tab === 'people' && <People />}
        </main>
        <nav class="tabbar" aria-label="메뉴">
          {TABS.map(([t, icon, label]) => (
            <button key={t} class={`tab ${tab === t ? 'active' : ''}`} aria-current={tab === t ? 'page' : undefined} onClick={() => go(t)}>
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
