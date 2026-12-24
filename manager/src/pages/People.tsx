import { useEffect, useState } from 'preact/hooks';
import type { User } from 'firebase/auth';
import { useApp } from '../state';
import { hubCode, saveHubConfig } from '../db';
import { cleanCode, newInviteCode, wrapKey } from '../e2ee';
import { type DeviceMode, type Person, type PersonKind, MODE_LABEL, PERSON_KIND_LABEL } from '../types';
import { QrImage } from '../components';
import { agoLabel, copyText, josa } from '../util';
import { isService, OPERATOR_SEES } from '../service';
import { NewPassword, PersonForm, PW_ERROR } from './Setup';

const loadAuth = () => import('../auth');

export function People() {
  const { hub, people, person, selectPerson, toast, global, disconnect } = useApp();
  const [adding, setAdding] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [showHub, setShowHub] = useState(false);
  const [renewing, setRenewing] = useState(false);
  const [others, setOthers] = useState<{ mail: string; at: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const [pw, setPw] = useState('');
  const [pwKey, setPwKey] = useState(0); // 저장한 뒤 비밀번호 칸을 비운다
  const [progress, setProgress] = useState('');
  const fb = { projectId: hub.cfg.projectId, apiKey: hub.cfg.apiKey };
  const code = hubCode(hub.cfg);
  const locked = !!hub.cfg.key;

  useEffect(() => {
    let live = true;
    loadAuth()
      .then((a) => a.currentUser(fb))
      .then(async (u) => {
        if (!live) return;
        setUser(u);
        if (u && isService()) setOthers(await (await loadAuth()).coManagers(fb, hub.cfg.hubId));
      })
      .catch(() => {}); // 함께 관리하는 계정은 주인만 볼 수 있다
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hub]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function signIn(): Promise<User> {
    const a = await loadAuth();
    const u = user ?? (await a.googleSignIn(fb));
    setUser(u);
    return u;
  }

  async function renewHub() {
    if (locked && !pw) throw new Error(PW_ERROR);
    const a = await loadAuth();
    let u = user!;
    if (!(await a.freshLogin(u))) u = await a.googleSignIn(fb);
    if (!(await a.ownsSpace(fb, u, hub.cfg.hubId))) throw new Error('이 사람 목록을 처음 만든 구글 계정으로만 할 수 있어요.');
    let notMine: string[] = [];
    const next = await hub.renewHub(async (n, fids) => {
      notMine = await a.evictManagers(fb, u, fids);
      await a.linkHub(fb, u.uid, n.hubId, `${global.managerName}의 사람 목록 (${people.length}명)`, n.key && (await wrapKey(n.key, pw)));
    });
    saveHubConfig(next);
    await a.unlinkHub(fb, u.uid, hub.cfg.hubId).catch(() => {});
    await a.endSessions(fb).catch(() => alert('매니저 코드는 새로 만들었지만 다른 기기의 구글 로그인은 끊지 못했어요. 구글 계정 → 보안에서 잃어버린 기기를 로그아웃해 주세요.'));
    const names = people.filter((p) => notMine.includes(p.id)).map((p) => p.name).join(', ');
    if (names) alert(`${names}: 함께 관리하던 사람이 추가한 학생이에요. 설정 → 기기 → 「연결 코드 새로 만들기」까지 눌러야 그 사람이 완전히 끊겨요.`);
    location.reload();
  }

  return (
    <div class="page">
      <h2 class="page-title">사람 관리</h2>

      <section class="card">
        <div class="card-head">
          <h3>관리하는 사람 ({people.length})</h3>
          {!adding && (
            <button class="btn primary small" onClick={() => setAdding(true)}>
              ＋ 사람 추가
            </button>
          )}
        </div>
        {adding && (
          <div class="subcard">
            <PersonForm
              hub={hub}
              toast={toast}
              onAdded={(id) => {
                setAdding(false);
                selectPerson(id, { tab: 'settings', section: 'devices' });
              }}
              onCancel={() => setAdding(false)}
            />
          </div>
        )}
        <ul class="people-list">
          {people.map((p) => (
            <PersonRow
              key={p.id}
              p={p}
              current={p.id === person.id}
              busy={busy}
              act={act}
              user={user}
              signIn={signIn}
              managerName={global.managerName}
              fb={fb}
            />
          ))}
        </ul>
        {hub.parked.length > 0 && (
          <div class="alert warn small">
            운영자가 이용을 중지한 학생: {hub.parked.map((p) => p.name).join(', ')}. 그 학생의 기기는 연결이 끊겼고 기록도 열 수 없어요. 자세한 것은 운영자에게 물어봐 주세요.
          </div>
        )}
        <p class="muted small">
          사람마다 일과표·제출물·질문·기기가 따로 있고, 학생 기기는 자기 공간만 볼 수 있어서 다른 학생의 기록은 못 봐요. AI·알림 설정은 모든 사람이 같이 써요.
        </p>
      </section>

      <section class="card">
        <h3>종단간 암호화 {locked ? <span class="chip ok">켜짐</span> : <span class="chip">꺼짐</span>}</h3>
        {locked ? (
          <p class="muted small">
            일과표·사진·질문·설정은 이 기기와 학생 기기에서 잠근 다음 저장돼요. 키는 연결 코드에만 들어 있어서 Firebase 주인도 내용을 볼 수 없어요. 날짜와 시각만 잠기지 않아요. AI 기능을 쓸 때는 사진·글이 AI 회사로 가고, 알림도 잠긴 채로 가서 선생님 기기에서만 풀려요.
            {isService() && ` ${OPERATOR_SEES}`}
          </p>
        ) : (
          <>
            <p class="muted small">
              켜면 지금까지의 기록을 포함해 모든 내용을 잠가요. 끝나면 학생 기기와 다른 매니저 기기를 <b>새 코드로 다시 연결</b>해야 해요 (예전 코드에는 키가 없어요). 구글 메일 초대는 지워져요.
            </p>
            <button
              class="btn primary"
              disabled={busy}
              onClick={() => {
                if (!confirm('모든 기록을 잠글까요? 끝나면 모든 학생 기기를 새 연결 코드로 다시 연결해야 해요.')) return;
                void act(async () => {
                  const next = await hub.encryptAll((d, n) => setProgress(`${d}/${n}명 잠그는 중…`));
                  saveHubConfig(next);
                  if (user) {
                    const a = await loadAuth();
                    for (const p of people) if (p.email) await a.deleteInvite(fb, p.email).catch(() => {});
                  }
                  toast('잠갔어요. 이제 기기들을 새 코드로 다시 연결해 주세요.');
                  location.reload();
                });
              }}
            >
              {progress || '암호화 켜기'}
            </button>
          </>
        )}
      </section>

      <section class="card">
        <h3>구글 계정</h3>
        {user ? (
          <>
            <p class="small">
              로그인: <b>{user.email}</b>
            </p>
            {locked && (
              <>
                <p class="muted small">복구 비밀번호는 새 기기에서 되찾을 때 필요해요. 잊으면 아무도 못 풀어요. 여기서 새로 저장하면 예전 비밀번호는 못 써요.</p>
                <div class="form">
                  <NewPassword key={pwKey} onChange={setPw} />
                </div>
              </>
            )}
            <div class="row wrap">
              <button
                class="btn"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    if (locked && !pw) throw new Error(PW_ERROR);
                    const a = await loadAuth();
                    const wk = locked ? await wrapKey(hub.cfg.key!, pw) : undefined;
                    await a.linkHub(fb, user.uid, hub.cfg.hubId, `${global.managerName}의 사람 목록 (${people.length}명)`, wk);
                    setPw('');
                    setPwKey((k) => k + 1);
                    toast('구글 계정에 저장했어요. 새 기기에서 「구글 계정으로 되찾기」로 불러올 수 있어요.');
                  })
                }
              >
                이 사람 목록을 구글 계정에 저장
              </button>
              {isService() ? (
                <button class="btn ghost" disabled={busy} onClick={disconnect}>
                  로그아웃
                </button>
              ) : (
                <button
                  class="btn ghost"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await (await loadAuth()).googleSignOut(fb);
                      setUser(null);
                    })
                  }
                >
                  로그아웃
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <p class="muted small">
              구글로 로그인하면 ① 사람 목록을 계정에 저장해서 새 아이패드에서 되찾을 수 있고 ② 학생을 구글 메일로 초대할 수 있어요 (학생은 앱에서 「구글로 로그인」만 누르면 연결돼요).
            </p>
            <button class="btn" disabled={busy} onClick={() => act(async () => void (await signIn()))}>
              구글로 로그인
            </button>
          </>
        )}
      </section>

      <section class="card">
        <h3>다른 매니저 기기 연결</h3>
        <p class="muted small">다른 보호자의 휴대폰 같은 기기에서 이 사람 목록을 같이 관리하려면, 그 기기에서 매니저 웹앱을 열고 「매니저 코드로 접속」에 이 코드를 넣어요.</p>
        <button class="btn ghost small" onClick={() => setShowHub(!showHub)}>
          {showHub ? '숨기기' : '매니저 코드 보기'}
        </button>
        {showHub && (
          <div>
            <div class="qr-row">
              <div class="qr-box">
                <QrImage text={code} size={180} />
              </div>
            </div>
            <pre class="code wrap">{code}</pre>
            <button class="btn small" onClick={() => copyText(code, toast)}>
              매니저 코드 복사
            </button>
            <p class="alert warn small">이 코드는 모든 학생을 관리할 수 있는 열쇠예요. 학생 기기나 남에게 주지 마세요.</p>
          </div>
        )}
        {others.length > 0 && (
          <div class="small">
            <h4>함께 관리하는 구글 계정 ({others.length})</h4>
            <ul>
              {others.map((o) => (
                <li key={o.mail + o.at}>
                  {o.mail || '메일을 알 수 없는 계정'} <span class="muted">· 마지막으로 연 때 {agoLabel(o.at)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {isService() && user && (
          <>
            <p class="muted small">{others.length > 0 && '모르는 계정이 보이거나, '}코드가 다른 사람에게 알려졌거나, 매니저 기기를 잃어버렸다면 새로 만드세요. 다른 매니저 기기가 모두 끊겨요.</p>
            <button class="btn ghost small danger-text" onClick={() => setRenewing(!renewing)}>
              {renewing ? '닫기' : '매니저 코드 새로 만들기'}
            </button>
            {renewing && (
              <div class="subcard form">
                <p class="small">
                  학생 기기와 기록은 그대로예요. 복구 비밀번호는 새로 정하고, 끝나면 이 기기도 구글로 다시 로그인해요. 잃어버린 기기에서 학생 기록까지 빼 갔을까 걱정되면, 학생마다 「설정 → 기기 → 연결 코드 새로 만들기」도 눌러 주세요.
                </p>
                {locked && <NewPassword onChange={setPw} />}
                <button class="btn danger" disabled={busy} onClick={() => act(renewHub)}>
                  {busy ? '바꾸는 중…' : '새로 만들고 다른 기기 모두 끊기'}
                </button>
              </div>
            )}
          </>
        )}
      </section>

      <section class="card">
        <h3>이 기기</h3>
        {isService() && <p class="muted small">로그아웃하면 다른 구글 계정으로 들어올 수 있어요. 학생 기록은 지워지지 않아요.</p>}
        <button class="btn ghost danger-text" onClick={disconnect}>
          이 기기에서 로그아웃
        </button>
      </section>

      {isService() && user && (
        <section class="card">
          <h3>계정 지우기</h3>
          <p class="muted small">
            모든 학생의 기록, 사람 목록, 구글 로그인 계정 정보를 서버에서 지워요. 학생 기기는 모두 연결이 끊겨요. 되돌릴 수 없어요. (매니저 코드로 함께 관리하는 사람 목록이면 내 계정만 지워지고 학생 기록은 주인에게 남아요)
          </p>
          <button
            class="btn ghost danger-text"
            disabled={busy}
            onClick={() =>
              act(async () => {
                const a = await loadAuth();
                if (!(await a.freshLogin(user))) throw new Error('안전을 위해 로그아웃했다가 다시 로그인한 다음, 5분 안에 눌러 주세요.');
                const mine = await a.ownsSpace(fb, user, hub.cfg.hubId);
                if (prompt(mine ? `학생 ${people.length}명의 기록과 계정을 모두 지워요. 되돌릴 수 없어요.\n\n지우려면 「계정 지우기」라고 넣어 주세요.` : '내 계정을 지워요. 지우려면 「계정 지우기」라고 넣어 주세요.')?.trim() !== '계정 지우기') return;
                if (mine) {
                  for (const p of people) if (p.email) await a.deleteInvite(fb, p.email).catch(() => {});
                  await hub.wipeAll((d, n) => setProgress(`${d}/${n}명 지우는 중…`));
                }
                await a.deleteAccount(fb, user);
                saveHubConfig(null);
                location.replace(location.pathname);
              })
            }
          >
            {busy && progress ? progress : '계정과 모든 기록 지우기'}
          </button>
        </section>
      )}
    </div>
  );
}

function PersonRow({
  p,
  current,
  busy,
  act,
  user,
  signIn,
  managerName,
  fb,
}: {
  p: Person;
  current: boolean;
  busy: boolean;
  act: (fn: () => Promise<void>) => Promise<void>;
  user: User | null;
  signIn: () => Promise<User>;
  managerName: string;
  fb: { projectId: string; apiKey: string };
}) {
  const { hub, people, selectPerson, toast } = useApp();
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(p.name);
  const [kind, setKind] = useState<PersonKind>(p.kind);
  const [mode, setMode] = useState<DeviceMode>(p.defaultMode);
  const [email, setEmail] = useState(p.email ?? '');
  const [code, setCode] = useState(''); // 방금 만든 초대 번호. 어디에도 저장하지 않는다
  const [devCount, setDevCount] = useState<number | null>(null);

  useEffect(() => {
    hub
      .person(p.id)
      .listDeviceIds()
      .then((x) => setDevCount(x.length))
      .catch(() => {});
  }, [hub, p.id]);

  return (
    <li class={`person-row ${current ? 'on' : ''}`}>
      <div class="person-head">
        <div>
          <span class={`person-icon ${p.kind}`}>{p.name.slice(0, 1)}</span> <b>{p.name}</b>{' '}
          <span class="chip">{PERSON_KIND_LABEL[p.kind]}</span> <span class="muted small">{MODE_LABEL[p.defaultMode]}</span>
          <div class="muted small">
            기기 {devCount ?? '…'}대{p.email ? ` · 구글 초대: ${p.email}` : ''}
          </div>
        </div>
        <div class="row">
          {!current && (
            <button
              class="btn small"
              onClick={() => {
                selectPerson(p.id);
              }}
            >
              보기
            </button>
          )}
          <button
            class="btn ghost small"
            aria-expanded={edit}
            onClick={() => {
              // 닫았다 열면 저장된 값부터 다시 (다른 기기에서 바꿨을 수도 있다)
              setName(p.name);
              setKind(p.kind);
              setMode(p.defaultMode);
              setEmail(p.email ?? '');
              setCode('');
              setEdit(!edit);
            }}
          >
            {edit ? '닫기' : '수정'}
          </button>
        </div>
      </div>
      {edit && (
        <div class="subcard form">
          <label>
            이름
            <input value={name} maxLength={20} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
          </label>
          <div class="grid2">
            <label>
              종류
              <select value={kind} onChange={(e) => setKind((e.target as HTMLSelectElement).value as PersonKind)}>
                {(Object.keys(PERSON_KIND_LABEL) as PersonKind[]).map((k) => (
                  <option key={k} value={k}>
                    {PERSON_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              새 기기 기본 강도
              <select value={mode} onChange={(e) => setMode((e.target as HTMLSelectElement).value as DeviceMode)}>
                {(Object.keys(MODE_LABEL) as DeviceMode[]).map((m) => (
                  <option key={m} value={m}>
                    {MODE_LABEL[m]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            class="btn primary"
            disabled={busy || !name.trim()}
            onClick={() =>
              act(async () => {
                await hub.updatePerson(p.id, { name: name.trim(), kind, defaultMode: mode });
                toast('저장했어요');
                setEdit(false);
              })
            }
          >
            저장
          </button>

          <h4>구글 메일로 초대</h4>
          <p class="muted small">
            학생의 구글 메일을 넣으면, 학생이 앱에서 「구글로 로그인」{p.key ? '을 누르고 초대 번호를 넣으면' : '만 눌러도'} {p.name}의 기기로 연결돼요. 학생에게는 내 구글 메일이 보여요. (선생님이 구글로 로그인해 있어야 해요)
          </p>
          <div class="row">
            <input type="email" aria-label="학생의 구글 메일" autocomplete="off" placeholder="student@gmail.com" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
            <button
              class="btn"
              disabled={busy || !email.trim()}
              onClick={() =>
                act(async () => {
                  const a = await loadAuth();
                  if (!a.validEmail(email)) throw new Error('메일 주소가 맞지 않아요');
                  const u = await signIn();
                  const fresh = newInviteCode();
                  if (p.email && a.normEmail(p.email) !== a.normEmail(email)) await a.deleteInvite(fb, p.email).catch(() => {});
                  await a.putInvite(fb, u, email, {
                    ...(p.key ? { fid: '', to: p.id, wk: await wrapKey(p.key, cleanCode(fresh)) } : { fid: p.id }),
                    name: p.name,
                    mode: p.defaultMode,
                    managerName,
                    at: Date.now(),
                  });
                  await hub.updatePerson(p.id, { email: a.normEmail(email) });
                  setCode(p.key ? fresh : '');
                  toast(`${email} 초대를 만들었어요`);
                })
              }
            >
              초대 저장
            </button>
            {p.email && (
              <button
                class="btn ghost small"
                disabled={busy || !user}
                onClick={() =>
                  act(async () => {
                    const a = await loadAuth();
                    await a.deleteInvite(fb, p.email!);
                    await hub.updatePerson(p.id, { email: '' });
                    setEmail('');
                    setCode('');
                    toast('초대를 지웠어요 (이미 연결된 기기는 그대로예요)');
                  })
                }
              >
                초대 지우기
              </button>
            )}
          </div>
          {p.key && code && (
            <div class="alert" role="status">
              <p>
                초대 번호 <code>{code}</code>{' '}
                <button class="btn small" onClick={() => copyText(code, toast)}>
                  복사
                </button>
              </p>
              <p class="small">학생에게 직접 알려 주세요. 운영자와 서버는 이 번호를 몰라서 기록을 열어 볼 수 없어요. 이 창을 닫으면 다시 볼 수 없으니, 잊었으면 「초대 저장」을 다시 눌러 새 번호를 만드세요.</p>
            </div>
          )}
          {p.key && p.email && !code && <p class="muted small">초대 번호를 잊었으면 「초대 저장」을 다시 누르세요. 새 번호가 나오고 예전 번호는 못 써요.</p>}

          <h4 class="danger-text">삭제</h4>
          <p class="muted small">기기 연결을 끊고 이 사람의 기록을 서버에서 모두 지워요.</p>
          <button
            class="btn ghost danger-text"
            disabled={busy}
            onClick={() => {
              const typed = prompt(`${josa(`「${p.name}」`, '을', '를')} 지우면 기기 연결이 모두 끊기고 일과표·인증 기록·질문까지 전부 지워져요. 되돌릴 수 없어요.\n\n지우려면 이름을 똑같이 넣어 주세요.`);
              if (typed === null) return;
              if (typed.trim() !== p.name.trim()) return void act(async () => Promise.reject(new Error('이름이 달라서 지우지 않았어요')));
              void act(async () => {
                if (p.email && user) await (await loadAuth()).deleteInvite(fb, p.email).catch(() => {});
                // 보고 있던 사람이 사라지면 화면이 바뀐다: 다음 사람의 「사람 관리」로 먼저 옮겨 둔다
                const next = people.find((x) => x.id !== p.id);
                if (current && next) selectPerson(next.id, { tab: 'people' });
                await hub.removePerson(p.id);
                toast('지웠어요');
              });
            }}
          >
            이 사람 지우기
          </button>
        </div>
      )}
    </li>
  );
}
