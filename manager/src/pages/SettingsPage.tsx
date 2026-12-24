import { useState } from 'preact/hooks';
import { useApp, deviceLabel, isOnline } from '../state';
import { DeviceIcon } from '../icons';
import { getLook, setLook, type Look } from '../look';
import { pairingCode } from '../db';
import { disablePush, enablePush, needsHomeScreen, pushOnHere, pushSupported } from '../push';
import {
  type DeviceMode,
  type GlobalSettings,
  type Secrets,
  type Settings,
  DEFAULT_DISTRACTING_APPS,
  DEFAULT_PC_BLOCKED_APPS,
  DEFAULT_PC_KEYWORDS,
  MODE_HELP,
  MODE_LABEL,
  pickGlobal,
  QNA_GUIDE_MAX,
  QNA_GUIDE_SUBJECTS,
} from '../types';
import { agoLabel, clampInt, copyText, josa, koError, PIN_OK, pinFields } from '../util';
import { useUnsaved } from '../unsaved';
import { QrImage } from '../components';
import { AiFields } from './AiFields';
import { AiUsageCard } from './AiUsage';
import { cleanSecrets } from '../ai';
import { isService, serviceCapUsd } from '../service';
import { ModeSelect, modeOf } from './Devices';

/** GitHub Pages 주소(owner.github.io/repo/)에서 최신 릴리스 파일 주소를 만든다. */
// 앱마다 고정된 릴리스(student-app, pc-app)에 최신 파일을 덮어써 올린다 (.github/workflows)
function releaseAsset(tag: string, file: string, envName: string): string {
  const env = (import.meta as unknown as { env: Record<string, string | undefined> }).env[envName];
  if (env) return env;
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  if (m && repo) return `https://github.com/${m[1]}/${repo}/releases/download/${tag}/${file}`;
  return '';
}
export const apkUrl = () => releaseAsset('student-app', 'studymate-student.apk', 'VITE_APK_URL');
export const pcUrl = () => releaseAsset('pc-app', 'StudyMatePC.exe', 'VITE_PC_URL');
/** 학생 웹앱 주소 (매니저 주소 + student/) */
export const studentWebUrl = () => new URL('student/', location.origin + location.pathname.replace(/[^/]*$/, '')).href;

const lines = (t: string) => t.split('\n');
const clean = (xs: string[], lower = false) => [...new Set(xs.map((x) => (lower ? x.trim().toLowerCase() : x.trim())).filter(Boolean))];

type Section = 'devices' | 'rules' | 'ai' | 'notify' | 'security';
const SECTIONS: [Section, string][] = [
  ['devices', '기기'],
  ['rules', '규칙'],
  ['ai', 'AI·호칭'],
  ['notify', '알림'],
  ['security', '보안·기타'],
];

const QNA_GUIDE_HINT: Record<string, string> = {
  국어: '예) 지문 근거가 되는 문장을 먼저 짚어 줘. 선지는 왜 맞고 틀린지 하나씩.',
  수학: '예) 답부터 말하지 말고 풀이를 한 줄씩 단계별로. 비슷한 유형 문제 한 개 추가.',
  영어: '예) 문장 구조(주어·동사)를 먼저 분석하고 해석. 모르는 단어는 뜻과 예문.',
  탐구: '예) 개념 정의 → 쉬운 예시 → 헷갈리는 포인트 순서로. 교과서 용어를 써 줘.',
  한국사: '예) 시대 흐름(원인→결과)으로 설명하고 연도는 핵심만 외우게.',
  기타: '예) 과목이 애매하면 먼저 어떤 과목인지 확인하고 답해 줘.',
};

const LOOKS: [Look, string][] = [
  ['auto', '자동'],
  ['glass', '리퀴드 글래스'],
  ['flat', '기본'],
];

/** 이 기기(브라우저)에만 저장되는 화면 모양 */
function LookCard() {
  const [look, setL] = useState<Look>(getLook());
  return (
    <section class="card">
      <h3>이 기기 화면 모양</h3>
      <div class="seg small" role="radiogroup" aria-label="화면 모양">
        {LOOKS.map(([v, label]) => (
          <button
            key={v}
            class={look === v ? 'on' : ''}
            role="radio"
            aria-checked={look === v}
            onClick={() => {
              setLook(v);
              setL(v);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <p class="muted small">자동이면 아이폰·아이패드·맥에서는 리퀴드 글래스, 다른 기기에서는 기본 모양이에요. 이 기기에만 저장돼요.</p>
    </section>
  );
}

export function SettingsPage({ section }: { section: string }) {
  const { person, go } = useApp();
  const sec = SECTIONS.find(([s]) => s === section)?.[0] ?? 'devices';

  return (
    <div class="page settings">
      <h2 class="page-title">설정</h2>
      <nav class="subnav" aria-label="설정 메뉴">
        {SECTIONS.map(([s, label]) => (
          <button key={s} class={sec === s ? 'on' : ''} aria-current={sec === s ? 'page' : undefined} onClick={() => go('settings', { section: s })}>
            {label}
          </button>
        ))}
      </nav>
      <p class="muted small scope-note">
        {sec === 'ai' || sec === 'notify' ? '모든 사람 공통 설정이에요.' : `${person.name}에게만 적용돼요.`}
      </p>
      {sec === 'devices' && <DevicesSection />}
      {sec === 'rules' && <RulesSection />}
      {sec === 'ai' && <AiSection />}
      {sec === 'notify' && <NotifySection />}
      {sec === 'security' && <SecuritySection />}
    </div>
  );
}

// ---------------------------------------------------------------- 기기

type Platform = 'android' | 'windows' | 'ios' | 'google';

function DevicesSection() {
  const { hub, db, person, devices, command, toast, go, selectPerson } = useApp();
  const [busy, setBusy] = useState(false);
  const [platform, setPlatform] = useState<Platform>('android');
  const [mode, setMode] = useState<DeviceMode>(person.defaultMode);
  const [showCode, setShowCode] = useState(false);
  const effMode: DeviceMode = platform === 'ios' ? 'tutor' : mode;
  const code = pairingCode(db.cfg, effMode, person.name);
  const apk = apkUrl();
  const pc = pcUrl();
  const web = `${studentWebUrl()}#c=${code}`;
  const copy = (t: string, msg?: string) => copyText(t, toast, msg);
  const renew = async () => {
    const ask = [
      '연결 코드를 새로 만들까요? 옛 코드는 바로 못 쓰게 돼요.',
      `${person.name} 기기${devices.length ? ` ${devices.length}대` : ''}는 모두 끊겨서 새 QR로 다시 연결해야 해요. 일과표와 기록은 그대로 남아요.`,
      person.email && '구글 메일 초대도 지워지니 다시 초대해 주세요.',
      !isService() && '옛 코드로 AI 키도 볼 수 있었어요. AI 회사 사이트에서 키도 새로 발급해 바꿔 주세요.',
    ];
    if (!confirm(ask.filter(Boolean).join('\n\n'))) return;
    setBusy(true);
    try {
      if (person.email) {
        const a = await import('../auth');
        if (await a.currentUser(hub.cfg)) await a.deleteInvite(hub.cfg, person.email).catch(() => {});
      }
      await hub.renewPerson(person.id, (id) => selectPerson(id, { tab: 'settings', section: 'devices' }));
      toast('연결 코드를 새로 만들었어요. 기기를 새 QR로 다시 연결해 주세요');
    } catch (e) {
      toast(koError(e), 'err');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <section class="card">
        <h3>＋ {person.name} 기기 연결</h3>
        <div class="seg wrap">
          {(
            [
              ['android', '안드로이드'],
              ['windows', '윈도우 PC'],
              ['ios', '아이폰·아이패드'],
              ['google', '구글 로그인'],
            ] as [Platform, string][]
          ).map(([p, l]) => (
            <button key={p} class={platform === p ? 'on' : ''} onClick={() => setPlatform(p)}>
              {l}
            </button>
          ))}
        </div>

        {platform !== 'ios' && platform !== 'google' && (
          <div class="choice-grid compact">
            {(Object.keys(MODE_LABEL) as DeviceMode[]).map((m) => (
              <button key={m} type="button" class={`choice ${mode === m ? 'on' : ''}`} onClick={() => setMode(m)}>
                <b>{MODE_LABEL[m]}</b>
                <span class="muted small">{MODE_HELP[m]}</span>
              </button>
            ))}
          </div>
        )}

        {platform === 'android' && (
          <>
            <ol class="steps">
              <li>기기 카메라로 ①번 QR을 찍어 <b>스터디 메이트 앱(APK)</b>을 내려받아 설치해요. (출처를 알 수 없는 앱 설치 허용 필요)</li>
              <li>앱을 열고 「QR로 연결」을 눌러 ②번 QR을 찍어요.</li>
              <li>
                앱이 안내하는 권한을 켜요.{' '}
                {mode === 'tutor' ? '(과외용은 알림·카메라 정도만 필요해요)' : mode === 'weak' ? '(약하게는 접근성·다른 앱 위에 표시가 필요해요)' : '(접근성, 기기 관리자, 다른 앱 위에 표시, 알림, 배터리)'}
              </li>
            </ol>
            <div class="qr-row">
              <div class="qr-box">
                {apk ? <QrImage text={apk} size={190} /> : <div class="muted small">APK 주소를 알 수 없어요 (README 참고)</div>}
                <div class="small">① 앱 내려받기</div>
              </div>
              <div class="qr-box">
                <QrImage text={code} size={190} />
                <div class="small">② 연결 QR · {MODE_LABEL[mode]}</div>
              </div>
            </div>
          </>
        )}

        {platform === 'windows' && (
          <ol class="steps">
            <li>
              PC에서 <b>관리자 계정</b>으로 로그인한 뒤 <b>StudyMatePC.exe</b>를 받아 실행해요.
              {pc ? (
                <div class="row wrap">
                  <pre class="code wrap">{pc}</pre>
                  <button class="btn ghost small" onClick={() => copy(pc, '주소를 복사했어요')}>
                    주소 복사
                  </button>
                </div>
              ) : (
                <div class="muted small">다운로드 주소를 알 수 없어요 (README 「윈도우 PC」 참고)</div>
              )}
              <span class="muted small">「Windows의 PC 보호」 창이 뜨면 「추가 정보 → 실행」을 눌러요.</span>
            </li>
            <li>
              설치 창에 <b>연결 코드</b>를 붙여넣어요. 카톡 등으로 PC에 보내면 편해요.
              <div>
                <button class="btn small" onClick={() => copy(code, '연결 코드를 복사했어요')}>
                  연결 코드 복사 ({MODE_LABEL[mode]})
                </button>
              </div>
            </li>
            {mode === 'strong' && <li>학생 윈도우 계정은 <b>표준 사용자</b>여야 지킴이를 끌 수 없어요.</li>}
          </ol>
        )}

        {platform === 'ios' && (
          <>
            <p class="small">
              아이폰·아이패드는 애플 정책상 다른 앱을 감시하거나 잠글 수 없어서 <b>{MODE_LABEL.tutor}</b>로 연결돼요. 일정 알림, 사진 인증, 복습 퀴즈, 질문하기를 쓸 수 있어요.
            </p>
            <ol class="steps">
              <li>학생 기기 카메라로 아래 QR을 찍어 <b>Safari</b>로 열어요.</li>
              <li>
                공유 버튼 → <b>「홈 화면에 추가」</b> → 홈 화면의 아이콘으로 열어요. (그래야 알림을 받을 수 있어요)
              </li>
              <li>처음 열면 「알림 허용」을 눌러요.</li>
            </ol>
            <div class="qr-row">
              <div class="qr-box">
                <QrImage text={web} size={210} />
                <div class="small">학생 웹앱 + 연결</div>
              </div>
            </div>
            <button class="btn ghost small" onClick={() => copy(web, '링크를 복사했어요')}>
              링크 복사 (카톡으로 보내기)
            </button>
            <p class="muted small">링크를 가진 사람은 누구나 {person.name}의 기기로 들어올 수 있어요. {person.name}에게만 보내고, 연결한 뒤에는 대화방에서 지워 주세요.</p>
          </>
        )}

        {platform === 'google' && (
          <>
            <p class="small">
              학생의 구글 메일로 초대해 두면, 학생이 안드로이드 앱이나 학생 웹앱에서 <b>「구글로 로그인」</b>{person.key ? '을 누르고 초대 번호를 넣으면' : '만 눌러도'} {person.name}의 기기로 연결돼요. 기본 강도는{' '}
              <b>{MODE_LABEL[person.defaultMode]}</b>이에요.
            </p>
            {person.email ? <p class="small">지금 초대: <b>{person.email}</b></p> : <p class="muted small">아직 초대한 메일이 없어요.</p>}
            <button class="btn" onClick={() => go('people')}>
              사람 관리에서 초대하기
            </button>
          </>
        )}

        {platform !== 'google' && (
          <div>
            <button class="btn ghost small" onClick={() => setShowCode(!showCode)}>
              {showCode ? '코드 숨기기' : '연결 코드 글자로 보기'}
            </button>
            {showCode && (
              <>
                <pre class="code wrap">{code}</pre>
                <button class="btn small" onClick={() => copy(code)}>
                  연결 코드 복사
                </button>
              </>
            )}
            <p class="muted small">
              연결 코드는 {person.name} 공간의 열쇠예요. {person.name} 기기에만 쓰세요. 다른 사람에게 알려졌거나 기기를 잃어버렸다면 새로 만드세요.
            </p>
            <button class="btn ghost small danger-text" disabled={busy} onClick={renew}>
              {busy ? '기록 옮기는 중…' : '연결 코드 새로 만들기'}
            </button>
          </div>
        )}
      </section>

      <section class="card">
        <h3>연결된 기기 ({devices.length})</h3>
        {devices.length === 0 && <div class="muted">아직 없어요.</div>}
        <ul class="device-admin">
          {devices.map((d) => (
            <li key={d.id}>
              <div>
                <DeviceIcon d={d} /> <b>{deviceLabel(d)}</b> <span class="muted small">{d.model}</span>
                <br />
                <span class="muted small">
                  {isOnline(d) ? '연결됨' : `마지막 연결 ${agoLabel(d.lastSeen)}`} · 앱 {d.appVersion || '?'}
                </span>
                <div>
                  <ModeSelect d={d} />
                </div>
              </div>
              <button
                class="btn ghost small danger-text"
                onClick={async () => {
                  const strong = modeOf(d, command) === 'strong';
                  if (!confirm(`${deviceLabel(d)} 연결을 끊을까요?${strong ? ' 그 기기는 잠금·차단을 멈춰요.' : ''} 다시 쓰려면 새로 연결해야 해요.`)) return;
                  try {
                    await db.removeDevice(d.id);
                    toast('연결을 끊었어요');
                  } catch (e) {
                    toast((e as Error).message, 'err');
                  }
                }}
              >
                연결 끊기
              </button>
            </li>
          ))}
        </ul>
        <p class="muted small">관리 강도를 바꾸면 기기가 다음 동기화(30초 안) 때 바꿔요. 강하게 → 약하게/과외용으로 바꾸면 걸려 있던 자동 잠금도 풀려요.</p>
      </section>
    </>
  );
}

// ---------------------------------------------------------------- 규칙 (사람마다)

/** 고친 칸만 들고 있다가 저장할 때 지금 설정에 얹는다. 그 사이 다른 화면이나 기기에서 바꾼 것(시험·보상 등)을 되돌리지 않는다 */
function useDraft() {
  const { settings } = useApp();
  const [p, setP] = useState<Partial<Settings>>({});
  const dirty = Object.keys(p).length > 0;
  useUnsaved(dirty);
  return { s: { ...settings, ...p }, dirty, set: (x: Partial<Settings>) => setP((old) => ({ ...old, ...x })), reset: () => setP({}) };
}

/** 숫자 칸. 지우고 다시 쓰는 동안에는 비워 둔다 (저장할 때 clampInt 가 기본값을 넣는다) */
function Num({ v, set, min, max }: { v: number; set: (n: number) => void; min: number; max: number }) {
  return <input type="number" inputMode="numeric" min={min} max={max} value={Number.isNaN(v) ? '' : v} onInput={(e) => set((e.target as HTMLInputElement).valueAsNumber)} />;
}

function SaveBar({ dirty, busy, onSave, label = '저장' }: { dirty: boolean; busy: boolean; onSave: () => void; label?: string }) {
  return (
    <div class={`savebar ${dirty ? 'dirty' : ''}`}>
      <span class="muted small">{dirty ? '저장하지 않은 변경이 있어요' : '저장됨'}</span>
      <button class="btn primary" disabled={busy || !dirty} onClick={onSave}>
        {busy ? '저장 중…' : label}
      </button>
    </div>
  );
}

function RulesSection() {
  const { db, toast, person, devices, command } = useApp();
  const { s, set, dirty, reset } = useDraft();
  const [busy, setBusy] = useState(false);
  const modes = new Set(devices.map((d) => modeOf(d, command)));
  const onlyTutor = devices.length > 0 && [...modes].every((m) => m === 'tutor');

  async function save() {
    setBusy(true);
    try {
      const fixed: Settings = {
        ...s,
        graceMinutes: clampInt(s.graceMinutes, 0, 120, 10),
        maxRetakes: clampInt(s.maxRetakes, 0, 10, 2),
        remindBeforeEndMin: clampInt(s.remindBeforeEndMin, 0, 60, 5),
        repeatEveryMin: clampInt(s.repeatEveryMin, 1, 60, 3),
        distractionLockThreshold: clampInt(s.distractionLockThreshold, 0, 50, 3),
        defaultQuizCount: clampInt(s.defaultQuizCount, 1, 10, 3),
        qnaNightStart: clampInt(s.qnaNightStart, 0, 23, 22),
        qnaNightEnd: clampInt(s.qnaNightEnd, 0, 23, 8),
        distractingApps: clean(s.distractingApps),
        pcBlockedApps: clean(s.pcBlockedApps, true).map((x) => (x.endsWith('.exe') ? x : `${x}.exe`)),
        pcDistractingKeywords: clean(s.pcDistractingKeywords),
        allowedApps: clean(s.allowedApps ?? []),
        pcAllowedApps: clean(s.pcAllowedApps ?? [], true).map((x) => (x.endsWith('.exe') ? x : `${x}.exe`)),
        pcAllowedKeywords: clean(s.pcAllowedKeywords ?? []),
      };
      await db.saveSettings(fixed);
      reset();
      toast('규칙을 저장했어요. 기기에 곧 반영돼요.');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="form">
      <section class="card">
        <h3>인증 · 퀴즈</h3>
        <p class="muted small">
          과목마다 사진 기준이 달라요: 수학은 문제와 풀이 과정, 국어·영어는 밑줄·필기, 탐구·한국사는 공부한 개념 페이지. 복습 퀴즈는 탐구·한국사만 기본으로 자동 출제돼요
          (일과표에서 항목마다 바꿀 수 있어요).
        </p>
        <div class="grid2">
          <label>
            끝나고 인증까지 여유 (분)
            <Num v={s.graceMinutes} min={0} max={120} set={(n) => set({ graceMinutes: n })} />
          </label>
          <label>
            AI 반려 후 다시 찍기 횟수
            <Num v={s.maxRetakes} min={0} max={10} set={(n) => set({ maxRetakes: n })} />
          </label>
          <label>
            재촬영을 다 써도 반려되면
            <select value={s.escalation} onChange={(e) => set({ escalation: (e.target as HTMLSelectElement).value as Settings['escalation'] })}>
              <option value="lock">선생님이 확인할 때까지 잠금</option>
              <option value="pass">일단 통과, 선생님에게 표시</option>
            </select>
            <span class="muted small">잠금은 「강하게」 기기에서만 돼요</span>
          </label>
          <label>
            AI 판정 엄격도
            <select value={s.strictness} onChange={(e) => set({ strictness: (e.target as HTMLSelectElement).value as Settings['strictness'] })}>
              <option value="lenient">너그럽게</option>
              <option value="normal">보통</option>
              <option value="strict">엄격하게</option>
            </select>
          </label>
          <label>
            끝나기 몇 분 전 알림
            <Num v={s.remindBeforeEndMin} min={0} max={60} set={(n) => set({ remindBeforeEndMin: n })} />
          </label>
          <label>
            미인증 시 반복 알림 간격 (분)
            <Num v={s.repeatEveryMin} min={1} max={60} set={(n) => set({ repeatEveryMin: n })} />
          </label>
          <label>
            기본 퀴즈 문제 수
            <Num v={s.defaultQuizCount} min={1} max={10} set={(n) => set({ defaultQuizCount: n })} />
          </label>
        </div>
        <label class="toggle">
          <input type="checkbox" checked={s.qnaAutoAi} onChange={(e) => set({ qnaAutoAi: (e.target as HTMLInputElement).checked })} />
          질문이 오면 항상 AI가 먼저 바로 답하기 (선생님은 나중에 덧붙일 수 있어요)
        </label>
        <label class="toggle">
          <input type="checkbox" checked={s.qnaAutoNight !== false} onChange={(e) => set({ qnaAutoNight: (e.target as HTMLInputElement).checked })} />
          밤에는 AI가 먼저 바로 답하기 (선생님이 자는 시간)
        </label>
        {s.qnaAutoNight !== false && (
          <div class="row wrap">
            <label>
              시작 (시)
              <Num v={s.qnaNightStart ?? 22} min={0} max={23} set={(n) => set({ qnaNightStart: n })} />
            </label>
            <label>
              끝 (시)
              <Num v={s.qnaNightEnd ?? 8} min={0} max={23} set={(n) => set({ qnaNightEnd: n })} />
            </label>
            <span class="muted small">한국 시간. 기본은 밤 22시 ~ 아침 8시예요.</span>
          </div>
        )}
      </section>

      <section class="card">
        <h3>질문 답변 가이드</h3>
        <p class="muted small">
          AI가 질문에 답할 때(AI 초안, 자동 답) 이 지침을 따라요. 공통 지침 + 질문한 과목의 지침이 같이 적용돼요. 비워 두면 기본(친절하게 단계별로 설명)대로 답해요.
        </p>
        <label>
          공통 지침
          <textarea
            rows={3}
            maxLength={QNA_GUIDE_MAX}
            placeholder="예) 정답만 알려 주지 말고 힌트부터 줘. 마지막에 비슷한 연습 문제 하나를 내 줘. 어려운 말은 쉽게 풀어서."
            value={s.qnaGuide ?? ''}
            onInput={(e) => set({ qnaGuide: (e.target as HTMLTextAreaElement).value })}
          />
        </label>
        {QNA_GUIDE_SUBJECTS.map((sub) => (
          <label key={sub}>
            {sub}
            <textarea
              rows={2}
              maxLength={QNA_GUIDE_MAX}
              placeholder={QNA_GUIDE_HINT[sub]}
              value={s.qnaGuides?.[sub] ?? ''}
              onInput={(e) => set({ qnaGuides: { ...(s.qnaGuides ?? {}), [sub]: (e.target as HTMLTextAreaElement).value } })}
            />
          </label>
        ))}
        <p class="muted small">저장을 눌러야 학생 기기에도 적용돼요. 지침은 각 사람마다 따로 적어요.</p>
      </section>

      {onlyTutor ? (
        <section class="card muted small">
          {person.name}의 기기가 모두 「{MODE_LABEL.tutor}」라서 딴짓 차단·잠금 규칙은 쓰이지 않아요. 기기 관리 강도는 「기기」에서 바꿀 수 있어요.
        </section>
      ) : (
        <>
          <section class="card">
            <h3>집중 시간 오락 차단 (태블릿)</h3>
            <p class="muted small">
              일과표에서 <b>휴식·식사·취침·아픔·병원</b>이 아닌 모든 일정이 집중 시간이에요. 오락 앱을 열면 기기가 바로 되돌리고 <b>경고</b>를 띄워요.
              <br />
              강하게: 경고를 다 쓰고 또 열면 <b>잠기고</b> 알림이 와요. 약하게: 잠그지 않고 그 횟수에 선생님에게 <b>알림</b>만 와요.
            </p>
            <label class="toggle">
              <input type="checkbox" checked={s.blockDistractions} onChange={(e) => set({ blockDistractions: (e.target as HTMLInputElement).checked })} />
              집중 시간에 아래 앱을 열면 경고하고 기록하기
            </label>
            <label class="toggle">
              <input type="checkbox" checked={s.blockGames} onChange={(e) => set({ blockGames: (e.target as HTMLInputElement).checked })} />
              게임으로 분류된 앱도 모두 막기
            </label>
            <label class="toggle">
              <input type="checkbox" checked={s.aiAppCheck ?? true} onChange={(e) => set({ aiAppCheck: (e.target as HTMLInputElement).checked })} />
              목록에 없는 앱·프로그램·사이트는 AI가 오락인지 판단하기 (앱마다 한 번, 하루 최대 40번)
            </label>
            <label>
              몇 번째에 잠글까요(약하게: 알릴까요)? <span class="muted small">(그 전까지는 경고만 · 0 = 경고만)</span>
              <Num v={s.distractionLockThreshold} min={0} max={50} set={(n) => set({ distractionLockThreshold: n })} />
              <span class="muted small">
                {s.distractionLockThreshold > 1
                  ? `→ 경고 ${s.distractionLockThreshold - 1}번, ${s.distractionLockThreshold}번째에 잠금 (일정마다 새로 세요)`
                  : s.distractionLockThreshold === 1
                    ? '→ 경고 없이 처음부터 바로 잠금'
                    : '→ 경고만 하고 잠그지 않음'}
              </span>
            </label>
            <div class="grid2">
              <label>
                막을 앱 (패키지 이름, 한 줄에 하나)
                <textarea rows={6} value={s.distractingApps.join('\n')} onInput={(e) => set({ distractingApps: lines((e.target as HTMLTextAreaElement).value) })} />
                <button type="button" class="btn ghost small" onClick={() => set({ distractingApps: [...DEFAULT_DISTRACTING_APPS] })}>
                  기본 목록으로
                </button>
                <span class="muted small">크롬이나 삼성 인터넷을 막으면 태블릿에 깔린 다른 브라우저도 같이 막아요. 보안 폴더 같은 숨긴 공간에만 깔린 앱은 「언제나 허용할 앱」에 넣은 것 말고 모두 막아요.</span>
              </label>
              <label>
                언제나 허용할 앱 (게임 분류·AI 판단보다 우선)
                <textarea rows={6} value={(s.allowedApps ?? []).join('\n')} onInput={(e) => set({ allowedApps: lines((e.target as HTMLTextAreaElement).value) })} />
              </label>
            </div>
          </section>

          <section class="card">
            <h3>PC</h3>
            <label class="toggle">
              <input type="checkbox" checked={s.pcBlockDuringStudy} onChange={(e) => set({ pcBlockDuringStudy: (e.target as HTMLInputElement).checked })} />
              집중 시간에 아래 프로그램은 끄고, 아래 말이 제목에 있는 창(사이트)은 내리고 경고하기
            </label>
            <label class="toggle">
              <input type="checkbox" checked={s.pcFollowTablet} onChange={(e) => set({ pcFollowTablet: (e.target as HTMLInputElement).checked })} />
              태블릿이 잠기면(인증 안 함·반려·딴짓) PC도 같이 잠그기
            </label>
            <div class="grid2">
              <label>
                집중 시간에 끌 프로그램 (실행 파일 이름)
                <textarea rows={6} value={s.pcBlockedApps.join('\n')} onInput={(e) => set({ pcBlockedApps: lines((e.target as HTMLTextAreaElement).value) })} />
                <button type="button" class="btn ghost small" onClick={() => set({ pcBlockedApps: [...DEFAULT_PC_BLOCKED_APPS] })}>
                  기본 목록으로
                </button>
              </label>
              <label>
                딴짓으로 볼 창 제목 (사이트 이름 등)
                <textarea
                  rows={6}
                  value={s.pcDistractingKeywords.join('\n')}
                  onInput={(e) => set({ pcDistractingKeywords: lines((e.target as HTMLTextAreaElement).value) })}
                />
                <button type="button" class="btn ghost small" onClick={() => set({ pcDistractingKeywords: [...DEFAULT_PC_KEYWORDS] })}>
                  기본 목록으로
                </button>
              </label>
              <label>
                언제나 허용할 프로그램
                <textarea rows={4} value={(s.pcAllowedApps ?? []).join('\n')} onInput={(e) => set({ pcAllowedApps: lines((e.target as HTMLTextAreaElement).value) })} />
              </label>
              <label>
                허용할 창 제목 (예: 인강 채널 이름, EBS)
                <textarea
                  rows={4}
                  value={(s.pcAllowedKeywords ?? []).join('\n')}
                  onInput={(e) => set({ pcAllowedKeywords: lines((e.target as HTMLTextAreaElement).value) })}
                />
              </label>
            </div>
            <p class="muted small">유튜브로 인강을 듣는다면 「허용할 창 제목」에 강의 채널 이름을 넣으세요. 「오늘 → 기기」의 「최근 창 기록」에서 실제 프로그램 이름을 볼 수 있어요.</p>
          </section>
        </>
      )}
      <SaveBar dirty={dirty} busy={busy} onSave={save} label="규칙 저장" />
    </div>
  );
}

// ---------------------------------------------------------------- AI · 알림 (모든 사람 공통)

function useGlobalDraft() {
  const { global, hubSecrets } = useApp();
  const [g, setG] = useState<Partial<GlobalSettings>>({});
  const [sec, setSec] = useState<Partial<Secrets>>({});
  const dirty = Object.keys(g).length + Object.keys(sec).length > 0;
  useUnsaved(dirty);
  return {
    g: { ...global, ...g },
    sec: { ...hubSecrets, ...sec },
    dirty,
    setG: (p: Partial<GlobalSettings>) => setG((x) => ({ ...x, ...p })),
    setSec: (p: Partial<Secrets>) => setSec((x) => ({ ...x, ...p })),
    reset: () => {
      setG({});
      setSec({});
    },
  };
}

function AiSection() {
  const { hub, toast, people } = useApp();
  const d = useGlobalDraft();
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await hub.saveGlobal(
        { ...d.g, managerName: d.g.managerName.trim() || '선생님' },
        cleanSecrets(d.sec),
      );
      d.reset();
      toast(`저장했어요. ${people.length}명 모두에게 반영돼요.`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="form">
      {isService() ? (
        <p class="muted small">
          AI는 서비스가 제공해요. 키를 넣거나 모델을 고를 필요가 없어요{serviceCapUsd() ? ` (선생님 한 분당 한 달 $${serviceCapUsd()}까지)` : ''}.
        </p>
      ) : (
      <section class="card">
        <h3>AI 회사 · 모델 · 키</h3>
        <AiFields g={d.g} set={d.setG} sec={d.sec} setSec={d.setSec} toast={toast} />
        <p class="muted small">
          키는 선생님 공간과 각 학생 공간에 저장돼서 학생 기기도 같은 키로 사진을 판정해요. 키가 새어 나가도 피해가 크지 않게 각 회사 사이트에서 월 사용 한도를 걸어 두세요.
        </p>
      </section>
      )}
      <AiUsageCard />
      <section class="card">
        <h3>이름</h3>
        <label>
          학생들이 나를 부르는 호칭
          <input value={d.g.managerName} maxLength={20} onInput={(e) => d.setG({ managerName: (e.target as HTMLInputElement).value })} />
        </label>
      </section>
      <SaveBar dirty={d.dirty} busy={busy} onSave={save} />
    </div>
  );
}

/** 자체 푸시: 이 기기(홈 화면 앱)로 바로 알림 */
function PushCard() {
  const { hub, toast, people } = useApp();
  const [on, setOn] = useState(pushOnHere());
  const [busy, setBusy] = useState(false);
  if (!pushSupported())
    return (
      <section class="card">
        <h3>이 기기로 바로 알림 받기</h3>
        <p class="muted small">
          {isService()
            ? '이 화면에서는 알림을 받을 수 없어요. 아이폰·아이패드는 사파리 공유 버튼 → 「홈 화면에 추가」로 연 앱에서 켜 주세요.'
            : '알림은 서비스 모드로 운영하는 매니저에서만 받을 수 있어요.'}
        </p>
      </section>
    );
  const run = async (f: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await f();
      setOn(pushOnHere());
      toast(ok);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section class="card">
      <div class="card-head">
        <h3>이 기기로 바로 알림 받기</h3>
        {on && <span class="chip ok">받는 중</span>}
      </div>
      <p class="muted small">
        앱을 따로 깔지 않고 이 기기로 인증·질문·잠금 알림을 받아요. 암호화한 공간은 알림 내용도 잠긴 채로 오고, 이 기기에서만 풀려요.
      </p>
      {needsHomeScreen() ? (
        <div class="alert small">아이폰·아이패드는 사파리 공유 버튼 → 「홈 화면에 추가」로 연 앱에서만 알림을 받을 수 있어요. 홈 화면 앱에서 다시 열어 주세요.</div>
      ) : on ? (
        <div class="row wrap">
          <button class="btn" disabled={busy || !people[0]} onClick={() => run(() => hub.person(people[0].id).notify('스터디 매니저 테스트', '이 알림이 보이면 연결 성공이에요'), '테스트 알림을 보냈어요. 몇 초 안에 와요')}>
            테스트 알림 보내기
          </button>
          <button class="btn ghost" disabled={busy} onClick={() => run(() => disablePush(hub, people), '이 기기는 알림을 그만 받아요')}>
            이 기기 끄기
          </button>
        </div>
      ) : (
        <button class="btn primary" disabled={busy} onClick={() => run(() => enablePush(hub, people), '이제 이 기기로 알림이 와요')}>
          알림 받기
        </button>
      )}
    </section>
  );
}

function NotifySection() {
  const { hub, toast, people } = useApp();
  const d = useGlobalDraft();
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await hub.saveGlobal(d.g);
      d.reset();
      toast(`저장했어요. ${people.length}명 모두에게 반영돼요.`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="form">
      <PushCard />
      <section class="card">
        <label class="toggle">
          <input type="checkbox" checked={d.g.dailyDigest !== false} onChange={(e) => d.setG({ dailyDigest: (e.target as HTMLInputElement).checked })} />
          하루 마무리 알림 받기
        </label>
        <p class="muted small">그날 마지막 일정이 끝나고 30분 뒤(늦어도 밤 11시 55분)에 「인증 5/6 · 못 한 것 · 퀴즈 점수 · 오락 시도」를 한 번 보내요. 내일 일과표가 비어 있으면 넣어 달라고도 알려 줘요. 안드로이드 태블릿이 보내요.</p>
      </section>
      <SaveBar dirty={d.dirty} busy={busy} onSave={save} />
    </div>
  );
}

// ---------------------------------------------------------------- 보안 · 기타 (사람마다)

function SecuritySection() {
  const { db, settings, toast, person, devices, command } = useApp();
  const { s, set, dirty, reset } = useDraft();
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const act = async (change: () => Promise<Partial<Settings>>, ok: string) => {
    setBusy(true);
    try {
      await db.saveSettings(await change());
      toast(ok);
      return true;
    } catch (e) {
      toast((e as Error).message, 'err');
      return false;
    } finally {
      setBusy(false);
    }
  };
  // 아직 새 버전으로 안 바뀐 기기가 있으면 그 기기가 아는 모양으로 저장한다
  const oldDevice = devices.some((d) => d.kind !== 'web' && !d.pinV);
  const savePin = async () => {
    if (await act(() => pinFields(pin, oldDevice), `PIN을 ${settings.pinHash ? '바꿨' : '정했'}어요. 잊지 않게 적어 두세요`)) setPin('');
  };
  const strong = devices.some((d) => modeOf(d, command) === 'strong') || person.defaultMode === 'strong';

  return (
    <div class="form">
      {strong && (
        <section class="card">
          <h3>보호자 긴급 해제 PIN</h3>
          <p class="muted small">
            잠긴 기기의 「보호자 PIN」에 넣으면 정해진 시간 동안 잠금이 풀리고 알림이 와요. 지금: {settings.pinHash ? '설정됨' : <b class="danger-text">없음</b>}
            {settings.pinHash && !settings.pinHash.startsWith('p2:') && !oldDevice && ' · 6자리 이상으로 한 번 다시 정하면 훨씬 안전하게 저장돼요.'}
          </p>
          <form
            class="row"
            onSubmit={(e) => {
              e.preventDefault();
              void savePin();
            }}
          >
            {/* 한 번만 넣으므로 무엇을 눌렀는지 보여 준다 */}
            <input
              inputMode="numeric"
              autocomplete="off"
              maxLength={8}
              placeholder="새 PIN (숫자 6~8자리)"
              aria-label="새 PIN"
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
            />
            <button class="btn" disabled={!PIN_OK.test(pin) || busy}>
              PIN {settings.pinHash ? '바꾸기' : '정하기'}
            </button>
          </form>
          <label class="block">
            PIN으로 풀리는 시간 (분)
            <Num v={s.pinUnlockMinutes} min={5} max={600} set={(n) => set({ pinUnlockMinutes: n })} />
          </label>
          {dirty && (
            <button
              class="btn primary"
              disabled={busy}
              onClick={async () => (await act(async () => ({ pinUnlockMinutes: clampInt(s.pinUnlockMinutes, 5, 600, 60) }), '저장했어요')) && reset()}
            >
              저장
            </button>
          )}
        </section>
      )}

      {person.kind === 'family' && (
        <section class="card">
          <h3>아이폰을 잠그고 싶다면</h3>
          <p class="small">
            아이폰은 애플 정책상 다른 앱이 잠글 수 없어요. 대신 애플의 <b>스크린 타임</b>(가족 공유)으로 이 아이패드에서 원격으로 다운타임을 걸 수 있어요.
          </p>
          <ol class="steps small">
            <li>가족 공유에 {josa(person.name, '을', '를')} 넣고 내 역할을 「부모/보호자」로.</li>
            <li>설정 → 스크린 타임 → 가족 → {person.name} → 스크린 타임 켜기 + 스크린 타임 암호.</li>
            <li>
              잠그고 싶을 때: <b>다운타임 → 「내일까지 다운타임 켜기」</b> (또는 공부 시간마다 일정으로).
            </li>
          </ol>
          <p class="muted small">일정 알림·사진 인증·질문은 아이폰에서도 학생 웹앱으로 쓸 수 있어요 (「기기 → 아이폰·아이패드」).</p>
        </section>
      )}

      <LookCard />
      <section class="card">
        <h3>버전</h3>
        <p class="small">
          매니저 웹앱 <code>{__BUILD_ID__.slice(0, 7)}</code> · 새 버전이 나오면 자동으로 새로고침돼요. 안드로이드 앱과 PC 프로그램도 3시간마다 스스로 업데이트를 확인해요.
          <br />
          <a href="licenses.txt" target="_blank" rel="noopener">
            오픈소스 라이선스
          </a>
        </p>
        <ul class="small">
          {devices.map((d) => (
            <li key={d.id}>
              <DeviceIcon d={d} /> {deviceLabel(d)}: {d.appVersion || '?'}
            </li>
          ))}
        </ul>
      </section>
      <GlobalPeek />
    </div>
  );
}

/** 공통 설정 요약 (사람 설정에 복사된 값이 맞는지) */
function GlobalPeek() {
  const { settings, global } = useApp();
  const mine = pickGlobal(settings);
  const differs = (Object.keys(global) as (keyof GlobalSettings)[]).some((k) => JSON.stringify(mine[k] ?? null) !== JSON.stringify(global[k] ?? null));
  if (!differs) return null;
  return <p class="muted small">공통 설정이 아직 이 사람에게 다 복사되지 않았어요. 「AI」에서 한 번 저장하면 맞춰져요.</p>;
}
