import { useState } from 'preact/hooks';
import { Db, parseFirebaseSnippet, parsePairingCode, type LocalConfig } from '../db';
import { defaultSettings } from '../types';
import { randomId, sha256Hex } from '../util';
import { testKey } from '../ai';
import { RULES_TEXT } from '../rules';

export function Setup({ onConnected }: { onConnected: (c: LocalConfig) => void }) {
  const [mode, setMode] = useState<'new' | 'join'>('new');
  const [snippet, setSnippet] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [rulesHint, setRulesHint] = useState(false);

  async function tryConnect(c: LocalConfig) {
    setBusy(true);
    setErr('');
    setRulesHint(false);
    const db = new Db(c);
    try {
      await Promise.race([
        db.selfTest(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('시간 초과 (Firestore 데이터베이스를 만들었는지 확인)')), 15000)),
      ]);
      await db.close();
      onConnected(c);
    } catch (e) {
      await db.close().catch(() => {});
      const msg = (e as Error).message || String(e);
      setErr(msg);
      if (/permission|insufficient/i.test(msg)) setRulesHint(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="setup">
      <h1>📘 스터디 매니저 시작하기</h1>
      <p class="muted">
        동생 태블릿과 이 아이패드가 같은 Firebase 프로젝트를 통해 연결돼요. 처음이면 README의 「1. Firebase 만들기」를
        먼저 따라 해 주세요.
      </p>
      <div class="seg">
        <button class={mode === 'new' ? 'on' : ''} onClick={() => setMode('new')}>
          처음 설정
        </button>
        <button class={mode === 'join' ? 'on' : ''} onClick={() => setMode('join')}>
          연결 코드로 접속
        </button>
      </div>

      {mode === 'new' ? (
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
          <button
            class="btn primary"
            disabled={busy}
            onClick={() => {
              const p = parseFirebaseSnippet(snippet);
              if (!p) return setErr('apiKey 와 projectId 를 찾지 못했어요. firebaseConfig 전체를 붙여넣어 주세요.');
              tryConnect({ ...p, fid: randomId(28) });
            }}
          >
            {busy ? '확인 중…' : '연결하기'}
          </button>
        </div>
      ) : (
        <div class="card">
          <h3>연결 코드</h3>
          <p class="muted small">다른 기기의 스터디 매니저 → 설정 → 「연결 코드 복사」로 받은 SM1. 으로 시작하는 코드예요.</p>
          <textarea rows={4} value={code} onInput={(e) => setCode((e.target as HTMLTextAreaElement).value)} />
          <button
            class="btn primary"
            disabled={busy}
            onClick={() => {
              const c = parsePairingCode(code);
              if (!c) return setErr('코드 형식이 맞지 않아요.');
              tryConnect(c);
            }}
          >
            {busy ? '확인 중…' : '접속하기'}
          </button>
        </div>
      )}

      {err && <div class="alert err">⚠️ {err}</div>}
      {rulesHint && (
        <div class="card">
          <h3>Firestore 보안 규칙을 바꿔 주세요</h3>
          <p class="small">Firebase 콘솔 → Firestore Database → 규칙 탭에 아래 내용을 붙여넣고 「게시」를 누른 다음 다시 연결하세요.</p>
          <pre class="code">{RULES_TEXT}</pre>
          <button class="btn" onClick={() => navigator.clipboard.writeText(RULES_TEXT)}>
            규칙 복사
          </button>
        </div>
      )}
    </div>
  );
}

export function FirstSettings({
  db,
  onCancel,
  toast,
}: {
  db: Db;
  onCancel: () => void;
  toast: (m: string, k?: 'ok' | 'err') => void;
}) {
  const [studentName, setStudentName] = useState('동생');
  const [managerName, setManagerName] = useState('형');
  const [key, setKey] = useState('');
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function save() {
    if (!/^\d{4,8}$/.test(pin)) return setMsg('엄마용 PIN은 숫자 4~8자리로 정해 주세요.');
    setBusy(true);
    try {
      const s = defaultSettings();
      s.studentName = studentName.trim() || '동생';
      s.managerName = managerName.trim() || '형';
      s.pinSalt = randomId(12);
      s.pinHash = await sha256Hex(s.pinSalt + pin);
      s.ntfyTopic = `studymate-${randomId(18).toLowerCase()}`;
      s.managerUrl = location.origin + location.pathname;
      await db.saveSecrets({ claudeApiKey: key.trim() });
      await db.saveSettings(s);
      toast('설정을 저장했어요');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="setup">
      <h1>기본 설정</h1>
      <div class="card form">
        <label>
          동생 이름(호칭)
          <input value={studentName} onInput={(e) => setStudentName((e.target as HTMLInputElement).value)} />
        </label>
        <label>
          동생이 나를 부르는 호칭
          <input value={managerName} onInput={(e) => setManagerName((e.target as HTMLInputElement).value)} />
        </label>
        <label>
          Claude API 키 <span class="muted small">(console.anthropic.com → API Keys, sk-ant- 로 시작)</span>
          <input type="password" value={key} placeholder="sk-ant-..." onInput={(e) => setKey((e.target as HTMLInputElement).value)} />
        </label>
        <div class="row">
          <button
            class="btn"
            disabled={!key || busy}
            onClick={async () => {
              setBusy(true);
              setMsg('');
              try {
                setMsg('✅ ' + (await testKey(key.trim(), defaultSettings().model)));
              } catch (e) {
                setMsg('⚠️ ' + (e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            키 테스트
          </button>
        </div>
        <label>
          엄마용 긴급 해제 PIN <span class="muted small">(숫자 4~8자리. 태블릿에서 이 PIN을 넣으면 잠금이 잠시 풀려요)</span>
          <input
            inputMode="numeric"
            type="password"
            value={pin}
            onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, ''))}
          />
        </label>
        {msg && <div class="alert">{msg}</div>}
        <div class="row">
          <button class="btn primary" disabled={busy} onClick={save}>
            저장하고 시작
          </button>
          <button class="btn ghost" onClick={onCancel}>
            처음으로
          </button>
        </div>
      </div>
    </div>
  );
}
