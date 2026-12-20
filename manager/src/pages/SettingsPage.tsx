import { useEffect, useState } from 'preact/hooks';
import { useApp, deviceIcon, deviceLabel, isOnline } from '../state';
import { pairingCode } from '../db';
import { type Settings, DEFAULT_DISTRACTING_APPS, DEFAULT_PC_BLOCKED_APPS, DEFAULT_PC_KEYWORDS } from '../types';
import { agoLabel, clampInt, randomId, sha256Hex } from '../util';
import { QrImage } from '../components';
import { testKey } from '../ai';

const MODELS: [string, string][] = [
  ['claude-opus-5-5', 'Claude Opus 5.5 (기본, 가장 꼼꼼함)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠르고 저렴)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴)'],
];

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

const lines = (t: string) => t.split('\n');
const clean = (xs: string[], lower = false) => [...new Set(xs.map((x) => (lower ? x.trim().toLowerCase() : x.trim())).filter(Boolean))];

export function SettingsPage({ onDisconnect }: { onDisconnect: () => void }) {
  const { db, settings, secrets, reloadSecrets, toast, devices } = useApp();
  const [s, setS] = useState<Settings>(settings);
  const [dirty, setDirty] = useState(false);
  const [key, setKey] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const code = pairingCode(db.cfg);
  const apk = apkUrl();
  const pc = pcUrl();

  useEffect(() => {
    if (!dirty) setS(settings);
  }, [settings, dirty]);

  const set = (p: Partial<Settings>) => {
    setS({ ...s, ...p });
    setDirty(true);
  };

  async function saveRules() {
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
        pinUnlockMinutes: clampInt(s.pinUnlockMinutes, 5, 600, 60),
        distractingApps: clean(s.distractingApps),
        pcBlockedApps: clean(s.pcBlockedApps, true).map((x) => (x.endsWith('.exe') ? x : `${x}.exe`)),
        pcDistractingKeywords: clean(s.pcDistractingKeywords),
        allowedApps: clean(s.allowedApps ?? []),
        pcAllowedApps: clean(s.pcAllowedApps ?? [], true).map((x) => (x.endsWith('.exe') ? x : `${x}.exe`)),
        pcAllowedKeywords: clean(s.pcAllowedKeywords ?? []),
        managerUrl: s.managerUrl || location.origin + location.pathname,
      };
      await db.saveSettings(fixed);
      setDirty(false);
      toast('설정을 저장했어요. 기기에 곧 반영돼요.');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function sendTestPush() {
    try {
      const r = await fetch(s.ntfyServer || 'https://ntfy.sh', {
        method: 'POST',
        body: JSON.stringify({
          topic: s.ntfyTopic,
          title: '스터디 매니저 테스트',
          message: '이 알림이 보이면 연결 성공이에요 👍',
          tags: ['white_check_mark'],
          click: s.managerUrl || location.href,
        }),
      });
      if (!r.ok) throw new Error(`ntfy ${r.status}`);
      toast('테스트 알림을 보냈어요');
    } catch (e) {
      toast(`알림 전송 실패: ${(e as Error).message}`, 'err');
    }
  }

  return (
    <div class="page">
      <section class="card">
        <h3>📱 동생 태블릿 연결</h3>
        <ol class="steps">
          <li>
            태블릿 카메라로 아래 왼쪽 QR을 찍어 <b>스터디 메이트 앱(APK)</b>을 내려받아 설치해요. (출처를 알 수 없는 앱 설치 허용 필요)
          </li>
          <li>앱을 열고 「QR로 연결」을 눌러 오른쪽 QR을 찍어요.</li>
          <li>앱이 안내하는 권한(접근성, 기기 관리자, 다른 앱 위에 표시, 알림, 배터리)을 모두 켜요.</li>
        </ol>
        <div class="qr-row">
          <div class="qr-box">
            {apk ? <QrImage text={apk} size={200} /> : <div class="muted small">APK 주소를 알 수 없어요 (README 참고)</div>}
            <div class="small">① 앱 내려받기</div>
            {apk && (
              <a class="small" href={apk}>
                {apk.replace(/^https:\/\//, '').slice(0, 48)}…
              </a>
            )}
          </div>
          <div class="qr-box">
            <QrImage text={code} size={200} />
            <div class="small">② 연결 QR</div>
            <button class="btn ghost small" onClick={() => setShowCode(!showCode)}>
              {showCode ? '코드 숨기기' : '코드로 보기'}
            </button>
          </div>
        </div>
        {showCode && (
          <div>
            <pre class="code wrap">{code}</pre>
            <button class="btn small" onClick={() => navigator.clipboard.writeText(code).then(() => toast('복사했어요'))}>
              연결 코드 복사
            </button>
            <p class="muted small">이 코드는 비밀번호와 같아요. 동생 태블릿과 형/엄마 기기에만 쓰세요.</p>
          </div>
        )}
      </section>

      <section class="card">
        <h3>💻 동생 윈도우 PC 연결</h3>
        <ol class="steps">
          <li>
            동생 PC에서 <b>관리자 계정</b>(형이나 엄마 계정)으로 로그인한 뒤, 아래 주소에서 <b>StudyMatePC.exe</b>를 받아 실행해요.
            {pc ? (
              <div class="row wrap">
                <pre class="code wrap">{pc}</pre>
                <button class="btn ghost small" onClick={() => navigator.clipboard.writeText(pc).then(() => toast('주소를 복사했어요'))}>
                  주소 복사
                </button>
              </div>
            ) : (
              <div class="muted small">다운로드 주소를 알 수 없어요 (README 「동생 윈도우 PC」 참고)</div>
            )}
            <span class="muted small">「Windows의 PC 보호」 창이 뜨면 「추가 정보 → 실행」을 눌러요.</span>
          </li>
          <li>
            설치 창에 <b>연결 코드</b>를 붙여넣고 설치해요. 코드는 아래 버튼으로 복사해서 카톡 등으로 PC에 보내면 편해요.
            <div>
              <button class="btn small" onClick={() => navigator.clipboard.writeText(code).then(() => toast('연결 코드를 복사했어요'))}>
                연결 코드 복사
              </button>
            </div>
          </li>
          <li>
            동생 윈도우 계정은 <b>표준 사용자</b>여야 지킴이를 끌 수 없어요. (설정 → 계정 → 가족 및 다른 사용자 → 계정 유형 변경)
          </li>
        </ol>
      </section>

      <section class="card">
        <h3>연결된 기기</h3>
        {devices.length === 0 && <div class="muted">아직 없어요.</div>}
        <ul class="device-admin">
          {devices.map((d) => (
            <li key={d.id}>
              <span>
                {deviceIcon(d)} <b>{deviceLabel(d)}</b> <span class="muted small">{d.model}</span>
                <br />
                <span class="muted small">
                  {isOnline(d) ? '연결됨' : `마지막 연결 ${agoLabel(d.lastSeen)}`} · 앱 {d.appVersion || '?'}
                </span>
              </span>
              <button
                class="btn ghost small danger-text"
                onClick={async () => {
                  if (!confirm(`${deviceLabel(d)} 연결을 끊을까요? 그 기기는 잠금·차단을 멈추고, 다시 쓰려면 새로 연결해야 해요.`)) return;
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
      </section>

      <section class="card">
        <h3>🔔 내 아이패드로 알림 받기 (ntfy)</h3>
        <ol class="steps">
          <li>App Store에서 <b>ntfy</b> 앱을 설치해요.</li>
          <li>
            ntfy 앱에서 ＋ → 토픽 이름에 아래 값을 넣고 구독해요. (서버: ntfy.sh 그대로)
            <pre class="code">{s.ntfyTopic}</pre>
            <button class="btn ghost small" onClick={() => navigator.clipboard.writeText(s.ntfyTopic).then(() => toast('복사했어요'))}>
              토픽 복사
            </button>
          </li>
          <li>알림 허용 후 아래 버튼으로 테스트해요.</li>
        </ol>
        <div class="row wrap">
          <button class="btn" onClick={sendTestPush}>
            테스트 알림 보내기
          </button>
          <label class="toggle">
            <input type="checkbox" checked={s.ntfyPhotos} onChange={(e) => set({ ntfyPhotos: (e.target as HTMLInputElement).checked })} />
            알림에 인증 사진도 붙이기
          </label>
        </div>
        <p class="muted small">토픽 이름을 아는 사람은 누구나 알림을 볼 수 있으니 다른 사람에게 알려주지 마세요. 사진 첨부는 ntfy 서버에서 몇 시간 뒤 지워져요.</p>
      </section>

      <section class="card form">
        <h3>📏 규칙</h3>
        <div class="grid2">
          <label>
            끝나고 인증까지 여유 (분)
            <input type="number" value={s.graceMinutes} onInput={(e) => set({ graceMinutes: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            AI 반려 후 다시 찍기 횟수
            <input type="number" value={s.maxRetakes} onInput={(e) => set({ maxRetakes: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            재촬영을 다 써도 반려면
            <select value={s.escalation} onChange={(e) => set({ escalation: (e.target as HTMLSelectElement).value as Settings['escalation'] })}>
              <option value="lock">형이 확인할 때까지 잠금</option>
              <option value="pass">일단 통과, 형에게 표시</option>
            </select>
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
            <input type="number" value={s.remindBeforeEndMin} onInput={(e) => set({ remindBeforeEndMin: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            미인증 시 반복 알림 간격 (분)
            <input type="number" value={s.repeatEveryMin} onInput={(e) => set({ repeatEveryMin: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            기본 퀴즈 문제 수
            <input type="number" value={s.defaultQuizCount} onInput={(e) => set({ defaultQuizCount: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            엄마 PIN으로 풀리는 시간 (분)
            <input type="number" value={s.pinUnlockMinutes} onInput={(e) => set({ pinUnlockMinutes: Number((e.target as HTMLInputElement).value) })} />
          </label>
          <label>
            동생 호칭
            <input value={s.studentName} onInput={(e) => set({ studentName: (e.target as HTMLInputElement).value })} />
          </label>
          <label>
            내 호칭
            <input value={s.managerName} onInput={(e) => set({ managerName: (e.target as HTMLInputElement).value })} />
          </label>
        </div>

        <h4>🎮 집중 시간 오락 차단 (경고 → 잠금)</h4>
        <p class="muted small">
          일과표에서 <b>휴식·식사·취침·아픔·병원</b>이 아닌 모든 일정(공부·퀴즈·기타)이 집중 시간이에요. 일정이 없는 빈 시간은 막지 않아요.
          집중 시간에 유튜브·인스타·게임 같은 오락을 열면 기기가 바로 되돌리고 <b>경고</b>를 띄워요. 경고는 기록만 남고 알림은 안 와요.
          경고를 다 쓰고 또 열면 그 기기가 <b>잠기고</b> 그때 알림이 와요.
        </p>
        <label class="toggle">
          <input type="checkbox" checked={s.blockDistractions} onChange={(e) => set({ blockDistractions: (e.target as HTMLInputElement).checked })} />
          집중 시간에 아래 앱을 열면 경고하고 기록하기 (태블릿)
        </label>
        <label class="toggle">
          <input type="checkbox" checked={s.blockGames} onChange={(e) => set({ blockGames: (e.target as HTMLInputElement).checked })} />
          게임으로 분류된 앱도 모두 막기
        </label>
        <label class="toggle">
          <input type="checkbox" checked={s.aiAppCheck ?? true} onChange={(e) => set({ aiAppCheck: (e.target as HTMLInputElement).checked })} />
          🤖 목록에 없는 앱·프로그램·사이트는 AI가 오락인지 판단하기 (앱마다 한 번, 하루 최대 40번 · 결과는 「기기」 화면에서 고칠 수 있어요)
        </label>
        <label>
          몇 번째에 잠글까요? (그 전까지는 경고만 · 0 = 경고만 하고 잠그지 않음)
          <input
            type="number"
            min={0}
            value={s.distractionLockThreshold}
            onInput={(e) => set({ distractionLockThreshold: Number((e.target as HTMLInputElement).value) })}
          />
          <span class="muted small">
            {s.distractionLockThreshold > 1
              ? `→ 경고 ${s.distractionLockThreshold - 1}번, ${s.distractionLockThreshold}번째에 잠금 (일정마다 새로 세요. 태블릿은 바로 다시 열어도 한 번 더, PC는 30초 안 중복은 한 번으로 쳐요)`
              : s.distractionLockThreshold === 1
                ? '→ 경고 없이 처음부터 바로 잠금'
                : '→ 경고만 하고 잠그지 않음'}
          </span>
        </label>
        <div class="grid2">
          <label>
            막을 앱 (패키지 이름, 한 줄에 하나)
            <textarea
              rows={6}
              value={s.distractingApps.join('\n')}
              onInput={(e) => set({ distractingApps: (e.target as HTMLTextAreaElement).value.split('\n') })}
            />
            <button type="button" class="btn ghost small" onClick={() => set({ distractingApps: [...DEFAULT_DISTRACTING_APPS] })}>
              기본 목록으로
            </button>
          </label>
          <label>
            언제나 허용할 앱 (패키지 이름 · 게임 분류·AI 판단보다 우선)
            <textarea rows={6} value={(s.allowedApps ?? []).join('\n')} onInput={(e) => set({ allowedApps: lines((e.target as HTMLTextAreaElement).value) })} />
          </label>
        </div>

        <h4>💻 PC 규칙</h4>
        <label class="toggle">
          <input type="checkbox" checked={s.pcBlockDuringStudy} onChange={(e) => set({ pcBlockDuringStudy: (e.target as HTMLInputElement).checked })} />
          집중 시간에 아래 프로그램은 끄고, 아래 말이 제목에 있는 창(사이트)은 내리고 경고하기
        </label>
        <label class="toggle">
          <input type="checkbox" checked={s.pcFollowTablet} onChange={(e) => set({ pcFollowTablet: (e.target as HTMLInputElement).checked })} />
          태블릿이 잠기면(인증 안 함·반려·딴짓) PC도 같이 잠그기
        </label>
        <p class="muted small">경고·잠금 기준은 위 「몇 번째에 잠글까요?」를 같이 써요. PC에서 막힌 횟수는 PC 것만 세요. PC 경고는 화면 가운데에 크게 떠요.</p>
        <div class="grid2">
          <label>
            집중 시간에 끌 프로그램 (실행 파일 이름, 한 줄에 하나)
            <textarea rows={7} value={s.pcBlockedApps.join('\n')} onInput={(e) => set({ pcBlockedApps: lines((e.target as HTMLTextAreaElement).value) })} />
            <button type="button" class="btn ghost small" onClick={() => set({ pcBlockedApps: [...DEFAULT_PC_BLOCKED_APPS] })}>
              기본 목록으로
            </button>
          </label>
          <label>
            딴짓으로 볼 창 제목 (사이트 이름 등, 한 줄에 하나)
            <textarea
              rows={7}
              value={s.pcDistractingKeywords.join('\n')}
              onInput={(e) => set({ pcDistractingKeywords: lines((e.target as HTMLTextAreaElement).value) })}
            />
            <button type="button" class="btn ghost small" onClick={() => set({ pcDistractingKeywords: [...DEFAULT_PC_KEYWORDS] })}>
              기본 목록으로
            </button>
          </label>
        </div>
        <div class="grid2">
          <label>
            언제나 허용할 프로그램 (실행 파일 이름)
            <textarea rows={4} value={(s.pcAllowedApps ?? []).join('\n')} onInput={(e) => set({ pcAllowedApps: lines((e.target as HTMLTextAreaElement).value) })} />
          </label>
          <label>
            허용할 창 제목 (이 말이 있으면 위 단어·AI 판단보다 우선해서 안 막아요. 예: 인강 채널 이름, EBS)
            <textarea
              rows={4}
              value={(s.pcAllowedKeywords ?? []).join('\n')}
              onInput={(e) => set({ pcAllowedKeywords: lines((e.target as HTMLTextAreaElement).value) })}
            />
          </label>
        </div>
        <p class="muted small">
          유튜브로 인강을 듣는다면 「허용할 창 제목」에 강의 채널 이름을 넣거나, 「YouTube」「유튜브」를 빼 주세요. PC 화면의 「최근 창 기록」에서 실제 프로그램 이름(예: steam.exe)을 확인할 수 있어요.
        </p>

        <div class="savebar">
          <span class="muted small">{dirty ? '저장하지 않은 변경이 있어요' : ''}</span>
          <button class="btn primary" disabled={busy || !dirty} onClick={saveRules}>
            💾 규칙 저장
          </button>
        </div>
      </section>

      <section class="card form">
        <h3>🤖 Claude (AI)</h3>
        <label>
          모델
          <select value={s.model} onChange={(e) => set({ model: (e.target as HTMLSelectElement).value })}>
            {MODELS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <p class="muted small">모델을 바꾸면 위 「규칙 저장」을 눌러 주세요. 현재 키: {secrets.claudeApiKey ? `${secrets.claudeApiKey.slice(0, 10)}…` : '없음'}</p>
        <label>
          새 API 키
          <input type="password" placeholder="sk-ant-..." value={key} onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
        </label>
        <div class="row">
          <button
            class="btn"
            disabled={busy || !(key || secrets.claudeApiKey)}
            onClick={async () => {
              setBusy(true);
              try {
                toast('✅ ' + (await testKey((key || secrets.claudeApiKey).trim(), s.model)));
              } catch (e) {
                toast((e as Error).message, 'err');
              } finally {
                setBusy(false);
              }
            }}
          >
            연결 테스트
          </button>
          <button
            class="btn primary"
            disabled={busy || !key}
            onClick={async () => {
              await db.saveSecrets({ claudeApiKey: key.trim() });
              await reloadSecrets();
              setKey('');
              toast('API 키를 바꿨어요');
            }}
          >
            키 저장
          </button>
        </div>
      </section>

      <section class="card form">
        <h3>🔑 엄마용 긴급 해제 PIN</h3>
        <p class="muted small">태블릿 잠금 화면의 「보호자 PIN」에 넣으면 정해진 시간 동안 잠금이 풀리고 형에게 알림이 와요.</p>
        <div class="row">
          <input inputMode="numeric" type="password" placeholder="새 PIN (숫자 4~8자리)" value={pin} onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))} />
          <button
            class="btn"
            disabled={!/^\d{4,8}$/.test(pin)}
            onClick={async () => {
              const salt = randomId(12);
              await db.saveSettings({ ...settings, pinSalt: salt, pinHash: await sha256Hex(salt + pin) });
              setPin('');
              toast('PIN을 바꿨어요');
            }}
          >
            PIN 바꾸기
          </button>
        </div>
      </section>

      <section class="card">
        <h3>📵 동생 아이폰은?</h3>
        <p class="small">
          아이폰은 애플 정책상 다른 앱이 잠글 수 없어요. 대신 애플의 <b>스크린 타임</b>을 쓰면 이 아이패드에서 원격으로 잠글 수 있어요.
        </p>
        <ol class="steps small">
          <li>엄마 아이폰: 설정 → 가족 → (동생) 이 가족 그룹에 있는지 확인 → 설정 → 가족 → 나(형) → 역할을 「부모/보호자」로.</li>
          <li>이 아이패드: 설정 → 스크린 타임 → 가족 → 동생 이름 → 스크린 타임 켜기 + 「스크린 타임 암호」 설정 (동생이 모르게).</li>
          <li>
            잠그고 싶을 때: 설정 → 스크린 타임 → 동생 → <b>다운타임 → 「내일까지 다운타임 켜기」</b> (또는 일정으로 공부 시간마다 자동).
          </li>
          <li>다운타임 중 허용할 앱(전화, 메시지 등)은 「항상 허용」에서 고르면 돼요.</li>
        </ol>
        <p class="muted small">자세한 단계는 README의 「아이폰 잠금」을 보세요.</p>
      </section>

      <section class="card">
        <h3>기타</h3>
        <div class="row wrap">
          <button class="btn ghost" onClick={() => navigator.clipboard.writeText(code).then(() => toast('연결 코드를 복사했어요'))}>
            다른 기기용 연결 코드 복사
          </button>
          <button
            class="btn ghost danger-text"
            onClick={() => {
              if (confirm('이 아이패드에서 연결을 끊을까요? (데이터는 지워지지 않아요. 연결 코드가 있으면 다시 접속할 수 있어요)')) onDisconnect();
            }}
          >
            이 기기 연결 끊기
          </button>
        </div>
      </section>
    </div>
  );
}
