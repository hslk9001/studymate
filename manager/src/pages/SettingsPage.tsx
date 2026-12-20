import { useEffect, useState } from 'preact/hooks';
import { useApp } from '../state';
import { pairingCode } from '../db';
import { type Settings, DEFAULT_DISTRACTING_APPS } from '../types';
import { clampInt, randomId, sha256Hex } from '../util';
import { QrImage } from '../components';
import { testKey } from '../ai';

const MODELS: [string, string][] = [
  ['claude-opus-5-5', 'Claude Opus 5.5 (기본, 가장 꼼꼼함)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠르고 저렴)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴)'],
];

/** GitHub Pages 주소(owner.github.io/repo/)에서 최신 APK 다운로드 주소를 만든다. */
export function apkUrl(): string {
  const env = (import.meta as unknown as { env: Record<string, string | undefined> }).env.VITE_APK_URL;
  if (env) return env;
  const m = /^([^.]+)\.github\.io$/.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  if (m && repo) return `https://github.com/${m[1]}/${repo}/releases/latest/download/studymate-student.apk`;
  return '';
}

export function SettingsPage({ onDisconnect }: { onDisconnect: () => void }) {
  const { db, settings, secrets, reloadSecrets, toast } = useApp();
  const [s, setS] = useState<Settings>(settings);
  const [dirty, setDirty] = useState(false);
  const [key, setKey] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const code = pairingCode(db.cfg);
  const apk = apkUrl();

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
        distractingApps: s.distractingApps.map((x) => x.trim()).filter(Boolean),
        managerUrl: s.managerUrl || location.origin + location.pathname,
      };
      await db.saveSettings(fixed);
      setDirty(false);
      toast('설정을 저장했어요. 태블릿에 곧 반영돼요.');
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

        <h4>🎮 공부 시간 딴짓 차단</h4>
        <label class="toggle">
          <input type="checkbox" checked={s.blockDistractions} onChange={(e) => set({ blockDistractions: (e.target as HTMLInputElement).checked })} />
          공부 시간에 아래 앱을 열면 막고 기록하기
        </label>
        <label class="toggle">
          <input type="checkbox" checked={s.blockGames} onChange={(e) => set({ blockGames: (e.target as HTMLInputElement).checked })} />
          게임으로 분류된 앱도 모두 막기
        </label>
        <label>
          딴짓 시도 몇 번이면 태블릿 잠금 (0 = 잠그지 않음)
          <input
            type="number"
            value={s.distractionLockThreshold}
            onInput={(e) => set({ distractionLockThreshold: Number((e.target as HTMLInputElement).value) })}
          />
        </label>
        <label>
          막을 앱 (패키지 이름, 한 줄에 하나)
          <textarea
            rows={6}
            value={s.distractingApps.join('\n')}
            onInput={(e) => set({ distractingApps: (e.target as HTMLTextAreaElement).value.split('\n') })}
          />
        </label>
        <button class="btn ghost small" onClick={() => set({ distractingApps: [...DEFAULT_DISTRACTING_APPS] })}>
          기본 목록으로
        </button>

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
