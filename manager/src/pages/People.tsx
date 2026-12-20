import { useEffect, useState } from 'preact/hooks';
import type { User } from 'firebase/auth';
import { useApp } from '../state';
import { hubCode } from '../db';
import { type DeviceMode, type Person, type PersonKind, MODE_LABEL, PERSON_KIND_LABEL } from '../types';
import { QrImage } from '../components';
import { PersonForm } from './Setup';

const loadAuth = () => import('../auth');

export function People() {
  const { hub, people, person, selectPerson, toast, global, disconnect } = useApp();
  const [adding, setAdding] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [showHub, setShowHub] = useState(false);
  const [busy, setBusy] = useState(false);
  const fb = { projectId: hub.cfg.projectId, apiKey: hub.cfg.apiKey };
  const code = hubCode(hub.cfg);

  useEffect(() => {
    let live = true;
    loadAuth()
      .then((a) => a.currentUser(fb))
      .then((u) => live && setUser(u))
      .catch(() => {});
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

  return (
    <div class="page">
      <h2 class="page-title">👥 사람 관리</h2>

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
        <p class="muted small">
          사람마다 일과표·제출물·질문·기기가 따로 있고, 학생 기기는 자기 공간만 볼 수 있어서 다른 학생의 기록은 못 봐요. AI·알림 설정은 모든 사람이 같이 써요.
        </p>
      </section>

      <section class="card">
        <h3>🔐 구글 계정</h3>
        {user ? (
          <>
            <p class="small">
              로그인: <b>{user.email}</b>
            </p>
            <div class="row wrap">
              <button
                class="btn"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    const a = await loadAuth();
                    await a.linkHub(fb, user.uid, hub.cfg.hubId, `${global.managerName}의 사람 목록 (${people.length}명)`);
                    toast('구글 계정에 저장했어요. 새 기기에서 「구글 계정으로 되찾기」로 불러올 수 있어요.');
                  })
                }
              >
                이 사람 목록을 구글 계정에 저장
              </button>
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
        <h3>🖥️ 다른 매니저 기기 연결</h3>
        <p class="muted small">엄마 아이폰 같은 다른 기기에서 이 사람 목록을 같이 관리하려면, 그 기기에서 매니저 웹앱을 열고 「매니저 코드로 접속」에 이 코드를 넣어요.</p>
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
            <button class="btn small" onClick={() => navigator.clipboard.writeText(code).then(() => toast('복사했어요'))}>
              매니저 코드 복사
            </button>
            <p class="alert warn small">⚠️ 이 코드는 모든 학생을 관리할 수 있는 열쇠예요. 학생 기기나 남에게 주지 마세요.</p>
          </div>
        )}
      </section>

      <section class="card">
        <h3>이 기기</h3>
        <button
          class="btn ghost danger-text"
          onClick={() => {
            if (confirm('이 기기에서 매니저 연결을 끊을까요? 데이터는 지워지지 않아요. 매니저 코드나 구글 계정으로 다시 들어올 수 있어요.')) disconnect();
          }}
        >
          이 기기에서 로그아웃
        </button>
      </section>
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
  const { hub, selectPerson, toast } = useApp();
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(p.name);
  const [kind, setKind] = useState<PersonKind>(p.kind);
  const [mode, setMode] = useState<DeviceMode>(p.defaultMode);
  const [email, setEmail] = useState(p.email ?? '');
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
          <span class="person-icon">{p.kind === 'tutee' ? '🎓' : '🏠'}</span> <b>{p.name}</b>{' '}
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
          <button class="btn ghost small" onClick={() => setEdit(!edit)}>
            {edit ? '닫기' : '수정'}
          </button>
        </div>
      </div>
      {edit && (
        <div class="subcard form">
          <label>
            이름
            <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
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

          <h4>📧 구글 메일로 초대</h4>
          <p class="muted small">
            학생의 구글 메일을 넣으면, 학생이 앱에서 「구글로 로그인」만 눌러도 {p.name}의 기기로 연결돼요. (형이 구글로 로그인해 있어야 해요)
          </p>
          <div class="row">
            <input type="email" placeholder="student@gmail.com" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
            <button
              class="btn"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  const a = await loadAuth();
                  if (!a.validEmail(email)) throw new Error('메일 주소가 맞지 않아요');
                  const u = await signIn();
                  if (p.email && a.normEmail(p.email) !== a.normEmail(email)) await a.deleteInvite(fb, p.email).catch(() => {});
                  await a.putInvite(fb, u, email, { fid: p.id, name: p.name, mode: p.defaultMode, managerName, at: Date.now() });
                  await hub.updatePerson(p.id, { email: a.normEmail(email) });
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
                    toast('초대를 지웠어요 (이미 연결된 기기는 그대로예요)');
                  })
                }
              >
                초대 지우기
              </button>
            )}
          </div>

          <h4 class="danger-text">삭제</h4>
          <button
            class="btn ghost danger-text"
            disabled={busy}
            onClick={() => {
              if (!confirm(`${p.name}을(를) 목록에서 지울까요? 그 사람 기기는 모두 연결이 끊겨요. (기록은 남아요)`)) return;
              void act(async () => {
                if (p.email && user) await (await loadAuth()).deleteInvite(fb, p.email).catch(() => {});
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
