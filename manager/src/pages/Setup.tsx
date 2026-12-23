import { useEffect, useRef, useState } from 'preact/hooks';
import type { User } from 'firebase/auth';
import { claimSpaces, Db, Hub, migrateLegacy, parseFirebaseSnippet, parseHubCode, parsePairingCode, type HubConfig } from '../db';
import {
  type DeviceMode,
  type GlobalSettings,
  type PersonKind,
  type Secrets,
  defaultGlobal,
  MODE_HELP,
  MODE_LABEL,
  PERSON_KIND_LABEL,
} from '../types';
import { copyText, easyPassword, koError, PIN_OK, pinFields, randomId } from '../util';
import { RULES_TEXT } from '../rules';
import { AiFields } from './AiFields';
import { cleanSecrets, keyFor } from '../ai';
import type { FbConfig, HubLink } from '../auth';
import { newKey, unwrapKey, wrapKey } from '../e2ee';
import { Icon } from '../icons';
import { isLoginReturn } from '../loginReturn';
import { isService, OPERATOR_SEES } from '../service';

type Toast = (m: string, k?: 'ok' | 'err') => void;
type Step = 'start' | 'firebase' | 'global' | 'code' | 'google';

const loadAuth = () => import('../auth');

async function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}

/** Firebase 프로젝트에 쓰기·읽기가 되는지 확인 */
async function checkFirebase(fb: FbConfig) {
  // 서비스 모드 규칙은 주인 없는 공간에 쓰지 못하게 한다. 운영자가 이미 확인한 Firebase 이므로 건너뛴다
  if (isService()) return;
  const db = new Db({ projectId: fb.projectId, apiKey: fb.apiKey, fid: randomId(28) });
  try {
    await withTimeout(db.selfTest(), 15000, '시간 초과 (Firestore 데이터베이스를 만들었는지 확인)');
  } finally {
    await db.close().catch(() => {});
  }
}

export function Setup({ onReady, toast }: { onReady: (h: HubConfig, personId?: string) => void; toast: Toast }) {
  const [step, setStep] = useState<Step>('start');
  const [after, setAfter] = useState<'global' | 'google'>('global');
  const [fb, setFb] = useState<FbConfig | null>(null);
  const [snippet, setSnippet] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [rulesHint, setRulesHint] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [hubs, setHubs] = useState<HubLink[] | null>(null);
  const [pw, setPw] = useState('');

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setErr('');
    setRulesHint(false);
    try {
      await fn();
    } catch (e) {
      setErr(koError(e));
      if (!isService() && /permission|insufficient|규칙/i.test(String(e))) setRulesHint(true);
    } finally {
      setBusy(false);
    }
  }

  /** other: 지금 로그인된 계정 말고 다른 구글 계정을 고른다 */
  async function googleFlow(c: FbConfig, other = false) {
    const auth = await loadAuth();
    const u = (!other && (await auth.currentUser(c))) || (await auth.googleSignIn(c));
    setUser(u);
    setHubs(null);
    setPw('');
    if (isService() && (await auth.isBlocked(c, u.uid, null))) {
      setStep('start');
      throw new Error('운영자가 이 계정의 이용을 중지했어요. 다른 계정으로 로그인하거나 운영자에게 물어봐 주세요.');
    }
    setHubs((await auth.readLinks(c, u.uid)).hubs);
  }

  const startService = (other = false) =>
    run(async () => {
      const c = (await loadAuth()).bakedFirebase()!;
      setFb(c);
      await googleFlow(c, other);
      setStep('google');
    });
  const logout = () =>
    run(async () => {
      const auth = await loadAuth();
      await auth.googleSignOut(fb ?? auth.bakedFirebase()!);
      setUser(null);
      setHubs(null);
      setStep('start');
    });
  // 로그인 페이지에서 돌아왔으면 버튼을 또 누르지 않아도 이어 간다
  useEffect(() => {
    if (!isService()) return;
    if (isLoginReturn(location.hash)) return void startService();
    // 이 브라우저에 이미 로그인된 계정이 있으면 보여 준다 (다른 계정으로 바꿀 수 있게)
    void loadAuth()
      .then((a) => a.currentUser(a.bakedFirebase()!))
      .then((u) => u && setUser(u))
      .catch(() => {});
  }, []);

  /** Firebase 설정이 필요한 단계로 간다. 빌드에 들어 있으면 붙여넣기를 건너뛴다 */
  async function needFirebase(next: 'global' | 'google') {
    setAfter(next);
    const baked = (await loadAuth()).bakedFirebase();
    if (!baked) return setStep('firebase');
    await run(async () => {
      await checkFirebase(baked);
      setFb(baked);
      setStep(next);
      if (next === 'google') await googleFlow(baked);
    });
  }

  return (
    <main class="setup">
      <h1>스터디 매니저</h1>
      {step === 'start' && isService() && (
        <>
          <p class="muted">학생의 일과표·인증 사진·질문을 한곳에서 관리해요. 구글 계정으로 바로 시작하세요.</p>
          <div class="choice-list">
            <button
              class="choice big"
              disabled={busy}
              onClick={() => startService()}
            >
              <b>{busy ? '로그인하는 중…' : '구글로 시작하기'}</b>
              <span class="muted small">처음이면 내 공간을 새로 만들고, 쓰던 계정이면 그대로 불러와요. AI 키는 필요 없어요.</span>
            </button>
            <button class="choice big" onClick={() => setStep('code')} disabled={busy}>
              <b>매니저 코드로 접속</b>
              <span class="muted small">다른 매니저 기기의 「사람 관리 → 다른 매니저 기기 연결」 코드 (SMH1.…)</span>
            </button>
          </div>
          {user && <Account user={user} busy={busy} onSwitch={() => startService(true)} onLogout={logout} />}
        </>
      )}
      {step === 'start' && !isService() && (
        <>
          <p class="muted">가족이나 과외 학생의 일과표·인증 사진·질문을 한곳에서 관리해요.</p>
          <div class="choice-list">
            <button class="choice big" onClick={() => needFirebase('global')} disabled={busy}>
              <b>처음 시작하기</b>
              <span class="muted small">Firebase 프로젝트를 연결하고 선생님 공간을 새로 만들어요 (README 「1. Firebase 만들기」 먼저)</span>
            </button>
            <button class="choice big" onClick={() => needFirebase('google')} disabled={busy}>
              <b>구글 계정으로 되찾기</b>
              <span class="muted small">다른 기기에서 구글 계정에 저장해 둔 사람 목록을 불러와요</span>
            </button>
            <button class="choice big" onClick={() => setStep('code')} disabled={busy}>
              <b>매니저 코드로 접속</b>
              <span class="muted small">다른 매니저 기기의 「사람 관리 → 다른 매니저 기기 연결」 코드 (SMH1.…)</span>
            </button>
          </div>
        </>
      )}

      {step === 'firebase' && (
        <div class="card">
          <h3>Firebase 설정 붙여넣기</h3>
          <p class="muted small">
            Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹) → <b>firebaseConfig</b> 부분을 통째로 복사해서 붙여넣어 주세요.
          </p>
          <textarea
            rows={7}
            placeholder={'const firebaseConfig = {\n  apiKey: "AIza...",\n  projectId: "my-project",\n  ...\n};'}
            value={snippet}
            onInput={(e) => setSnippet((e.target as HTMLTextAreaElement).value)}
          />
          <div class="row">
            <button
              class="btn primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const p = parseFirebaseSnippet(snippet);
                  if (!p) throw new Error('apiKey 와 projectId 를 찾지 못했어요. firebaseConfig 전체를 붙여넣어 주세요.');
                  await checkFirebase(p);
                  setFb(p);
                  setStep(after);
                  if (after === 'google') await googleFlow(p);
                })
              }
            >
              {busy ? '확인 중…' : '다음'}
            </button>
            <button class="btn ghost" onClick={() => setStep('start')}>
              뒤로
            </button>
          </div>
        </div>
      )}

      {step === 'global' && fb && <GlobalSetup fb={fb} user={user} toast={toast} onDone={onReady} onBack={() => setStep('start')} />}

      {step === 'google' && fb && (
        <div class="card">
          <h3>구글 계정의 사람 목록</h3>
          {user && <Account user={user} busy={busy} onSwitch={() => run(() => googleFlow(fb, true))} onLogout={logout} />}
          {busy && <p class="muted">불러오는 중…</p>}
          {hubs && hubs.length === 0 && isService() && <p>아직 만든 공간이 없어요. 아래 「새로 만들기」로 시작하세요.</p>}
          {hubs && hubs.length === 0 && !isService() && (
            <div class="alert">이 계정에 저장된 사람 목록이 없어요. 원래 쓰던 기기에서 「사람 관리 → 구글 계정에 저장」을 눌러 주세요.</div>
          )}
          {hubs?.some((h) => h.wk) && (
            <div class="form">
              <label>
                복구 비밀번호 <span class="muted small">(자물쇠 표시된 목록)</span>
                <input type="password" autocomplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} />
              </label>
            </div>
          )}
          <div class="choice-list">
            {(hubs ?? []).map((h) => (
              <button
                key={h.hubId}
                class="choice"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    // 암호화된 목록은 복구 비밀번호로 키를 푼다. 비밀번호가 없으면 Firebase 주인도 못 연다
                    const key = h.wk ? await unwrapKey(h.wk, pw) : null;
                    if (h.wk && !key) throw new Error(pw ? '복구 비밀번호가 틀렸어요.' : '복구 비밀번호를 넣어 주세요.');
                    const cfg: HubConfig = { projectId: fb.projectId, apiKey: fb.apiKey, hubId: h.hubId, ...(key ? { key } : {}) };
                    const hub = new Hub(cfg);
                    try {
                      await hub.readPeople();
                    } finally {
                      await hub.close();
                    }
                    onReady(cfg);
                  })
                }
              >
                <b>
                  {h.wk && <Icon name="lock" size={15} />} {h.label || '내 사람 목록'}
                </b>
                <span class="muted small">{new Date(h.at).toLocaleDateString('ko-KR')} 저장</span>
              </button>
            ))}
          </div>
          <div class="row">
            {!user && (
              <button class="btn primary" disabled={busy} onClick={() => run(() => googleFlow(fb))}>
                구글로 로그인
              </button>
            )}
            {user && isService() && (
              <button class={`btn ${hubs && hubs.length === 0 ? 'primary' : ''}`} disabled={busy} onClick={() => setStep('global')}>
                새로 만들기
              </button>
            )}
            <button class="btn ghost" onClick={() => setStep('start')}>
              뒤로
            </button>
          </div>
        </div>
      )}

      {step === 'code' && (
        <div class="card">
          <h3>매니저 코드</h3>
          <p class="muted small">SMH1. 로 시작하는 코드예요. (예전 버전의 SM1. 연결 코드도 돼요 — 그 사람이 첫 번째 사람이 돼요.)</p>
          <textarea rows={4} value={code} onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)} />
          <div class="row">
            <button
              class="btn primary"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const h = parseHubCode(code);
                  if (h) {
                    await checkFirebase(h);
                    const hub = new Hub(h);
                    try {
                      await withTimeout(hub.readPeople(), 15000, '시간 초과');
                    } finally {
                      await hub.close();
                    }
                    return onReady(h);
                  }
                  const old = parsePairingCode(code);
                  if (!old) throw new Error('코드 형식이 맞지 않아요.');
                  await checkFirebase(old);
                  onReady(await migrateLegacy(old), old.fid);
                })
              }
            >
              {busy ? '확인 중…' : '접속하기'}
            </button>
            <button class="btn ghost" onClick={() => setStep('start')}>
              뒤로
            </button>
          </div>
        </div>
      )}

      {err && <div class="alert err">{err}</div>}
      {rulesHint && <RulesHelp toast={toast} />}
    </main>
  );
}

/** 지금 로그인된 구글 계정 + 계정 바꾸기 */
function Account({ user, busy, onSwitch, onLogout }: { user: User; busy: boolean; onSwitch: () => void; onLogout: () => void }) {
  return (
    <div class="account">
      <p class="small">
        로그인: <b>{user.email}</b>
      </p>
      <div class="row wrap">
        <button class="btn small" disabled={busy} onClick={onSwitch}>
          다른 구글 계정으로
        </button>
        <button class="btn ghost small" disabled={busy} onClick={onLogout}>
          로그아웃
        </button>
      </div>
    </div>
  );
}

export const PW_ERROR = '복구 비밀번호를 두 칸에 똑같이, 맞히기 어려운 10자 이상으로 넣어 주세요.';

/** 새 복구 비밀번호: 두 번 넣어서 똑같을 때만 onChange 로 넘긴다 (아니면 '') */
export function NewPassword({ onChange }: { onChange: (pw: string) => void }) {
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const again = useRef<HTMLInputElement>(null);
  const set = (x: string, y: string) => {
    setA(x);
    setB(y);
    onChange(x.length >= 10 && !easyPassword(x) && x === y ? x : '');
  };
  // 아직 치는 중일 수 있으니, 앞부분이 맞는 동안에는 틀렸다고 하지 않는다
  const [cls, msg] = !a
    ? ['', '']
    : a.length < 10
      ? ['muted', `${10 - a.length}자 더 넣어 주세요.`]
      : easyPassword(a)
        ? ['danger-text', '너무 쉬운 비밀번호예요. 글자와 숫자를 섞거나 나만 아는 문장으로 해 주세요.']
        : a === b
          ? ['ok-text', '비밀번호가 똑같아요.']
          : a.startsWith(b)
            ? ['muted', '아래 칸에 한 번 더 넣어 주세요.']
            : ['danger-text', '두 비밀번호가 달라요.'];
  return (
    <>
      <label>
        복구 비밀번호 <span class="muted small">(10자 이상)</span>
        <input
          type="password"
          autocomplete="new-password"
          value={a}
          onInput={(e) => set((e.target as HTMLInputElement).value, b)}
          onKeyDown={(e) => e.key === 'Enter' && again.current?.focus()}
        />
      </label>
      <label>
        복구 비밀번호 한 번 더
        <input ref={again} type="password" autocomplete="new-password" value={b} onInput={(e) => set(a, (e.target as HTMLInputElement).value)} />
      </label>
      <p class={`small pw-msg ${cls}`} role="status">
        {msg}
      </p>
    </>
  );
}

function RulesHelp({ toast }: { toast: Toast }) {
  return (
    <div class="card">
      <h3>Firestore 보안 규칙을 바꿔 주세요</h3>
      <p class="small">Firebase 콘솔 → Firestore Database → 규칙 탭에 아래 내용을 붙여넣고 「게시」를 누른 다음 다시 해 보세요.</p>
      <pre class="code">{RULES_TEXT}</pre>
      <button class="btn" onClick={() => copyText(RULES_TEXT, toast)}>
        규칙 복사
      </button>
    </div>
  );
}

/** 처음 시작: 선생님 이름, 복구 비밀번호 (혼자 쓰는 방법이면 AI 도) → 선생님 공간 만들기 */
function GlobalSetup({
  fb,
  user,
  toast,
  onDone,
  onBack,
}: {
  fb: FbConfig;
  user: User | null;
  toast: Toast;
  onDone: (h: HubConfig) => void;
  onBack: () => void;
}) {
  const [g, setG] = useState<GlobalSettings>(() => ({
    ...defaultGlobal(),
    ...(isService() ? { managerName: '선생님' } : {}),
  }));
  const [sec, setSec] = useState<Secrets>({ claudeApiKey: '', geminiApiKey: '', openaiApiKey: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [pw, setPw] = useState('');

  async function create() {
    const key = isService() || keyFor(g.provider, sec);
    if (!key && !confirm('AI 키 없이 시작할까요? 사진 판정·일과표 읽기·퀴즈가 안 돼요. (나중에 설정에서 넣을 수 있어요)')) return;
    setBusy(true);
    setMsg('');
    try {
      if (isService() && user && !pw) throw new Error(PW_ERROR);
      // 새 목록은 처음부터 종단간 암호화로 잠근다
      const h: HubConfig = { projectId: fb.projectId, apiKey: fb.apiKey, hubId: randomId(28), key: newKey() };
      const hub = new Hub(h);
      const name = g.managerName.trim() || '선생님';
      try {
        if (isService()) {
          // 주인 등록 → 공통 설정(서버 주소·통행 키는 saveGlobal 이 채운다) → 내 구글 계정에 묶기
          await claimSpaces([h.hubId], h.hubId);
          await hub.saveGlobal({ ...g, managerName: name });
          await hub.savePeople([]);
          if (user) await (await loadAuth()).linkHub(fb, user.uid, h.hubId, `${name}의 학생들`, await wrapKey(h.key!, pw));
        } else {
          await hub.db.writeJson('config/global', { ...g, managerName: name });
          await hub.db.writeJson('config/secrets', cleanSecrets(sec));
          await hub.savePeople([]);
        }
      } finally {
        await hub.close();
      }
      onDone(h);
    } catch (e) {
      setMsg(koError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="card form">
      <h3>기본 설정</h3>
      {isService() && user && <p class="muted small">{user.email} 계정으로 만들어요.</p>}
      <label>
        학생들이 나를 부르는 호칭 {isService() && <span class="muted small">(예: 선생님, 민수쌤)</span>}
        <input value={g.managerName} maxLength={20} onInput={(e) => setG({ ...g, managerName: (e.target as HTMLInputElement).value })} />
      </label>
      {isService() && user && (
        <>
          <NewPassword onChange={setPw} />
          <p class="muted small">학생 기록은 이 기기에서 잠가서 저장돼요. 새 기기에서 구글로 되찾을 때 이 비밀번호가 필요하고, 잊으면 운영자도 풀 수 없어요.</p>
        </>
      )}
      {isService() ? (
        <p class="muted small">{OPERATOR_SEES}</p>
      ) : (
        <>
          <h4>AI</h4>
          <AiFields compact g={g} set={(p) => setG({ ...g, ...p })} sec={sec} setSec={(p) => setSec({ ...sec, ...p })} toast={toast} />
        </>
      )}
      {msg && <div class="alert err">{msg}</div>}
      <div class="row">
        <button class="btn primary" disabled={busy} onClick={create}>
          {busy ? '만드는 중…' : '다음: 학생 추가'}
        </button>
        <button class="btn ghost" onClick={onBack}>
          뒤로
        </button>
      </div>
    </div>
  );
}

/** 사람 추가 폼 (처음 시작 화면과 「사람 관리」에서 같이 쓴다) */
export function PersonForm({
  hub,
  toast,
  onAdded,
  onCancel,
  submitLabel = '추가',
}: {
  hub: Hub;
  toast: Toast;
  onAdded: (id: string) => void;
  onCancel?: () => void;
  submitLabel?: string;
}) {
  const [name, setName] = useState('');
  // 여러 선생님이 쓰는 서비스에서는 대부분 과외 학생이다
  const [kind, setKind] = useState<PersonKind>(isService() ? 'tutee' : 'family');
  const [mode, setMode] = useState<DeviceMode>(isService() ? 'tutor' : 'strong');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!name.trim()) return toast('이름을 넣어 주세요', 'err');
    if (pin && !PIN_OK.test(pin)) return toast('PIN은 숫자 6~8자리예요', 'err');
    setBusy(true);
    try {
      const p = await hub.addPerson(name, kind, mode);
      if (pin) {
        const d = hub.person(p.id);
        const s = await d.readJson<Record<string, unknown>>('config/settings', {});
        await d.writeJson('config/settings', { ...s, ...(await pinFields(pin)) });
        await d.bump((c) => c);
      }
      toast(`${p.name} 추가했어요`);
      setName('');
      setPin('');
      onAdded(p.id);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      class="form"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <label>
        이름(호칭)
        <input value={name} maxLength={20} placeholder={kind === 'family' ? '예: 민지' : '예: 김민수'} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </label>
      <div class="seg">
        {(Object.keys(PERSON_KIND_LABEL) as PersonKind[]).map((k) => (
          <button
            key={k}
            type="button"
            class={kind === k ? 'on' : ''}
            onClick={() => {
              setKind(k);
              setMode(k === 'tutee' ? 'tutor' : 'strong');
            }}
          >
            {PERSON_KIND_LABEL[k]}
          </button>
        ))}
      </div>
      <div>
        <div class="label">
          새 기기의 기본 관리 강도 <span class="muted small">(기기마다 나중에 바꿀 수 있어요)</span>
        </div>
        <div class="choice-grid">
          {(Object.keys(MODE_LABEL) as DeviceMode[]).map((m) => (
            <button key={m} type="button" class={`choice ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
              <b>{MODE_LABEL[m]}</b>
              <span class="muted small">{MODE_HELP[m]}</span>
            </button>
          ))}
        </div>
      </div>
      {mode === 'strong' && (
        <label>
          보호자 긴급 해제 PIN <span class="muted small">(숫자 6~8자리 · 잠긴 기기에서 이 PIN을 넣으면 잠시 풀려요 · 나중에 넣어도 돼요)</span>
          <input inputMode="numeric" autocomplete="off" maxLength={8} value={pin} onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))} />
        </label>
      )}
      <div class="row">
        <button class="btn primary" disabled={busy}>
          {busy ? '추가하는 중…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" class="btn ghost" onClick={onCancel}>
            취소
          </button>
        )}
      </div>
    </form>
  );
}

export function FirstPerson({
  hub,
  toast,
  onAdded,
  onCancel,
}: {
  hub: Hub;
  global: GlobalSettings;
  toast: Toast;
  onAdded: (id: string) => void;
  onCancel: () => void;
}) {
  return (
    <main class="setup">
      <h1>첫 학생 추가</h1>
      <p class="muted">관리할 사람을 추가해요. 가족은 「강하게」, 과외 학생은 「과외용」이 기본이에요.</p>
      <div class="card">
        <PersonForm hub={hub} toast={toast} onAdded={onAdded} submitLabel="추가하고 시작" />
      </div>
      <button class="btn ghost" onClick={onCancel}>
        {isService() ? '로그아웃' : '처음으로'}
      </button>
    </main>
  );
}
