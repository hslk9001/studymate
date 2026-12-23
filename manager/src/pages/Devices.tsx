import { useState } from 'preact/hooks';
import { useApp, isOnline, deviceLabel, canMonitor } from '../state';
import { DeviceIcon } from '../icons';
import { type AiAppVerdict, type Command, type DeviceMode, type DeviceStatus, type LockReason, type PcActivity, type Settings, DEFAULT_DISTRACTING_APPS, MODE_LABEL, MODE_HELP } from '../types';
import { agoLabel, dateKey, timeLabel } from '../util';

export const LOCK_LABEL: Record<LockReason['type'], string> = {
  manual: '선생님이 잠금',
  missing_photo: '인증 사진 안 냄',
  rejected: '선생님이 반려 → 다시 인증 필요',
  escalated: 'AI가 계속 반려 → 선생님 확인 필요',
  quiz: '복습 퀴즈 안 품',
  distraction: '집중 시간에 오락 (경고 후)',
};

const CAT_LABEL: Record<string, string> = {
  game: '게임',
  video: '영상',
  social: 'SNS',
  webtoon: '웹툰·웹소설',
  community: '커뮤니티',
  shopping: '쇼핑',
  music: '음악',
  messenger: '메신저',
  browser: '브라우저',
  study: '공부',
  tool: '도구',
  other: '기타',
};

type Rule = 'allow' | 'block' | '';

/** AI 판단을 선생님이 고친 상태: 허용 목록이나 막을 목록에 들어 있는지 */
function ruleOf(s: Settings, d: DeviceStatus, v: AiAppVerdict): Rule {
  const k = v.app.toLowerCase();
  const has = (xs: string[] | undefined) => (xs ?? []).some((x) => x.trim().toLowerCase() === k);
  if (d.kind === 'android') return has(s.allowedApps) ? 'allow' : has(s.distractingApps) ? 'block' : '';
  if (v.type === 'site') return has(s.pcAllowedKeywords) ? 'allow' : has(s.pcDistractingKeywords) ? 'block' : '';
  return has(s.pcAllowedApps) ? 'allow' : has(s.pcBlockedApps) ? 'block' : '';
}

function withRule(s: Settings, d: DeviceStatus, v: AiAppVerdict, rule: Rule): Partial<Settings> {
  const k = v.app.toLowerCase();
  const drop = (xs: string[] | undefined) => (xs ?? []).filter((x) => x.trim().toLowerCase() !== k);
  const add = (xs: string[], on: boolean) => (on ? [...xs, v.app] : xs);
  if (d.kind === 'android') {
    const base = s.distractingApps.length ? s.distractingApps : DEFAULT_DISTRACTING_APPS;
    return { allowedApps: add(drop(s.allowedApps), rule === 'allow'), distractingApps: add(drop(base), rule === 'block') };
  }
  if (v.type === 'site') {
    return { pcAllowedKeywords: add(drop(s.pcAllowedKeywords), rule === 'allow'), pcDistractingKeywords: add(drop(s.pcDistractingKeywords), rule === 'block') };
  }
  return { pcAllowedApps: add(drop(s.pcAllowedApps), rule === 'allow'), pcBlockedApps: add(drop(s.pcBlockedApps), rule === 'block') };
}

/** 기기가 AI에게 물어본 앱/프로그램/사이트. 선생님이 허용·막기로 고칠 수 있다 */
function AiAppsView({ d }: { d: DeviceStatus }) {
  const { db, settings, toast } = useApp();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const list = d.aiApps ?? [];
  if (list.length === 0) return null;
  const fun = list.filter((v) => v.entertainment).length;

  async function set(v: AiAppVerdict, rule: Rule) {
    setBusy(true);
    try {
      await db.saveSettings({ ...settings, ...withRule(settings, d, v, rule) });
      toast(rule === 'allow' ? `${v.label}: 언제나 허용해요` : rule === 'block' ? `${v.label}: 집중 시간엔 막아요` : `${v.label}: AI 판단대로 해요`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ai-apps">
      <button class="btn ghost small" onClick={() => setOpen(!open)}>
        AI 판단 {list.length}개 (오락 {fun}개) {open ? '숨기기' : '보기'}
      </button>
      {open && (
        <ul class="ai-list">
          {list.map((v) => {
            const rule = ruleOf(settings, d, v);
            const blocked = rule === 'block' || (rule === '' && v.entertainment);
            return (
              <li key={v.type + v.app}>
                <div class="ai-main">
                  <b>{v.label || v.app}</b> <span class="chip">{CAT_LABEL[v.category] ?? v.category}</span>{' '}
                  <span class={blocked ? 'bad' : 'good'}>{blocked ? '집중 시간엔 막음' : '막지 않음'}</span>
                  {rule && <span class="chip">선생님이 정함</span>}
                  <div class="muted small">
                    {v.type === 'site' ? '사이트' : v.app} · AI: {v.reason} · {agoLabel(v.at)}
                  </div>
                </div>
                <div class="row">
                  <button class={`btn small ${rule === 'allow' ? 'primary' : ''}`} disabled={busy} onClick={() => set(v, rule === 'allow' ? '' : 'allow')}>
                    허용
                  </button>
                  <button class={`btn small ${rule === 'block' ? 'danger' : ''}`} disabled={busy} onClick={() => set(v, rule === 'block' ? '' : 'block')}>
                    막기
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {open && <p class="muted small">다시 누르면 AI 판단대로 돌아가요. 허용·막기는 설정의 목록에 저장돼서 모든 기기에 적용돼요.</p>}
    </div>
  );
}

/** 이 기기의 관리 강도: 선생님이 정한 값 → 기기가 알려 준 값 → 강하게 */
export function modeOf(d: DeviceStatus, c: Command): DeviceMode {
  if (d.kind === 'web') return 'tutor';
  return c.deviceModes?.[d.id] ?? d.mode ?? 'strong';
}

export function ModeSelect({ d }: { d: DeviceStatus }) {
  const { db, command, toast } = useApp();
  const mode = modeOf(d, command);
  if (!canMonitor(d)) return <span class="chip">{MODE_LABEL.tutor} 고정</span>;
  return (
    <label class="mode-select">
      <select
        value={mode}
        aria-label={`${deviceLabel(d)} 관리 강도`}
        onChange={async (e) => {
          const m = (e.target as HTMLSelectElement).value as DeviceMode;
          try {
            await db.setDeviceMode(d.id, m);
            toast(`${deviceLabel(d)} → ${MODE_LABEL[m]}`);
          } catch (err) {
            toast((err as Error).message, 'err');
          }
        }}
      >
        {(Object.keys(MODE_LABEL) as DeviceMode[]).map((m) => (
          <option key={m} value={m}>
            {MODE_LABEL[m]}
          </option>
        ))}
      </select>
      {d.mode && d.mode !== mode && <span class="muted small"> (기기에 곧 반영돼요)</span>}
    </label>
  );
}

/** 기기별 보호 기능 경고 */
export function deviceWarnings(d: DeviceStatus, mode: DeviceMode = 'strong'): string[] {
  const w: string[] = [];
  const name = d.kind === 'windows' ? 'PC' : '태블릿';
  if (d.kind === 'android' && d.protections) {
    const p = d.protections;
    if (mode !== 'tutor' && !p.accessibility) w.push('접근성 서비스 꺼짐 (잠금/딴짓 차단이 동작 안 함)');
    if (mode === 'strong' && !p.deviceAdmin) w.push('기기 관리자 해제됨 (앱 삭제 가능)');
    if (mode !== 'tutor' && !p.overlay) w.push('"다른 앱 위에 표시" 권한 꺼짐');
    if (!p.notifications) w.push('알림 꺼짐');
    if (!p.exactAlarm) w.push('정확한 알람 권한 꺼짐 (알림이 늦을 수 있음)');
    if (!p.batteryOptIgnored) w.push('배터리 최적화 예외 아님 (앱이 꺼질 수 있음)');
    if (p.autoTime === false) w.push('자동 날짜/시간 꺼짐 (앱은 서버 시간으로 보정해요)');
  }
  if (d.kind === 'windows' && d.pc && mode !== 'tutor') {
    const p = d.pc.protections;
    if (p.studentIsAdmin) w.push(`지금 계정(${p.userName || '?'})이 관리자예요 → 지킴이를 끌 수 있어요. 학생 계정은 「표준 사용자」로 바꿔 주세요.`);
    if (!p.agent && p.userName) w.push('화면 쪽 지킴이가 안 떠 있어요');
    if (p.agentKills > 0) w.push(`오늘 지킴이를 ${p.agentKills}번 강제로 껐어요 (곧바로 다시 켜졌어요)`);
    if (!p.webview) w.push('잠금 화면 구성요소(WebView2)가 없어요 → 잠금 화면이 안 떠요. README 참고');
  }
  if (d.clockSkewSec && Math.abs(d.clockSkewSec) > 120)
    w.push(`${name} 시계가 ${Math.round(Math.abs(d.clockSkewSec) / 60)}분 틀려요 (시간을 바꾼 것 같아요)`);
  return w;
}

export function DevicesCard() {
  const { db, devices, command, settings, toast, go } = useApp();
  const [lockMsg, setLockMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function act(fn: () => Promise<void>, ok: string) {
    setBusy(true);
    try {
      await fn();
      toast(ok);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  const anyLocked = devices.some((d) => d.locked);
  const lockable = devices.filter((d) => modeOf(d, command) === 'strong');
  const pendingAll = command.manualLock.locked && devices.some((d) => isOnline(d) && !d.locked);

  return (
    <section class={`card lockcard ${anyLocked ? 'is-locked' : ''}`}>
      <div class="card-head">
        <h3>{settings.studentName} 기기</h3>
        <button class="btn ghost small" onClick={() => go('settings', { section: 'devices' })}>
          ＋ 기기 연결
        </button>
      </div>

      {devices.length === 0 && (
        <div class="alert">
          아직 연결된 기기가 없어요. <button class="link" onClick={() => go('settings', { section: 'devices' })}>설정 → 기기</button>에서 연결 QR이나 코드를 보여 주세요.
        </div>
      )}

      <div class="device-list">
        {devices.map((d) => (
          <DeviceRow key={d.id} d={d} busy={busy} act={act} lockMsg={lockMsg} />
        ))}
      </div>

      {lockable.length > 0 && (
      <div class="lock-actions">
        <input
          aria-label="잠금 화면에 보일 말"
          maxLength={100}
          placeholder={`잠금 화면에 보일 말 (예: ${settings.studentName}, 영어 단어 다시 해)`}
          value={lockMsg}
          onInput={(e) => setLockMsg((e.target as HTMLInputElement).value)}
        />
        <div class="row">
          <button class="btn danger" disabled={busy} onClick={() => act(() => db.setManualLock(true, lockMsg.trim()), '모든 기기에 잠금 명령을 보냈어요')}>
            모든 기기 잠그기
          </button>
          <button class="btn primary" disabled={busy} onClick={() => act(() => db.forgiveAll(), '잠금을 모두 풀었어요')}>
            잠금 모두 풀기
          </button>
        </div>
        {pendingAll && <div class="alert small">잠금 명령을 보냈어요. 기기가 받으면(최대 30초) 잠겨요.</div>}
        <p class="muted small">
          「잠금 모두 풀기」는 선생님이 건 잠금과 자동 잠금(미인증·딴짓)을 모든 기기에서 한 번에 풀어요. 이미 지난 일정의 인증은 면제 처리돼요.
          잠금은 「강하게」 기기에만 걸려요.
        </p>
      </div>
      )}
    </section>
  );
}

function DeviceRow({
  d,
  busy,
  act,
  lockMsg,
}: {
  d: DeviceStatus;
  busy: boolean;
  act: (fn: () => Promise<void>, ok: string) => Promise<void>;
  lockMsg: string;
}) {
  const { db, command } = useApp();
  const [open, setOpen] = useState(false);
  const online = isOnline(d);
  const label = deviceLabel(d);
  const myLock = command.deviceLocks?.[d.id];
  const mode = modeOf(d, command);
  const warnings = deviceWarnings(d, mode);
  const status = d.locked ? '잠김' : online ? '사용 중' : '꺼짐/연결 안 됨';

  return (
    <div class={`device ${d.locked ? 'is-locked' : ''} ${online ? '' : 'is-off'}`}>
      <div class="device-head">
        <div class="device-title">
          <span class="device-icon">
            <DeviceIcon d={d} size={22} />
          </span>
          <div>
            <div>
              <b>{label}</b> <span class={`chip ${d.locked ? 'bad' : online ? 'ok' : ''}`}>{status}</span>
            </div>
            <div class="muted small">
              마지막 연결 {agoLabel(d.lastSeen)}
              {d.battery >= 0 && d.kind === 'android' && ` · 배터리 ${d.battery}%${d.charging ? ' (충전 중)' : ''}`}
              {d.kind === 'windows' && d.battery >= 0 && d.battery <= 100 && ` · 배터리 ${d.battery}%${d.charging ? ' (충전 중)' : ''}`}
              {d.appVersion && ` · 앱 ${d.appVersion}`}
            </div>
          </div>
        </div>
        <div class="row">
          {mode !== 'strong' ? null : myLock?.locked ? (
            <button class="btn small" disabled={busy} onClick={() => act(() => db.setDeviceLock(d.id, false, ''), `${label} 잠금을 풀었어요`)}>
              이 기기 풀기
            </button>
          ) : (
            <button class="btn danger small" disabled={busy} onClick={() => act(() => db.setDeviceLock(d.id, true, lockMsg.trim()), `${label}에 잠금 명령을 보냈어요`)}>
              이 기기만 잠그기
            </button>
          )}
        </div>
      </div>

      <div class="row wrap small">
        <ModeSelect d={d} />
        <span class="muted small">{MODE_HELP[mode]}</span>
      </div>

      {d.pinOverrideUntil > Date.now() && (
        <div class="alert warn small">보호자 PIN으로 {timeLabel(d.pinOverrideUntil)}까지 잠금이 풀려 있어요.</div>
      )}
      {myLock?.locked && !d.locked && online && <div class="alert small">잠금 명령을 보냈어요. 곧 잠겨요.</div>}

      {d.locked && d.lockReasons.length > 0 && (
        <ul class="lock-reasons">
          {d.lockReasons.map((r, i) => (
            <li key={i}>
              <b>{LOCK_LABEL[r.type] ?? r.type}</b>
              {r.title && ` · ${r.title}`}
              {r.source && <span class="chip">{r.source} 따라 잠김</span>} <span class="muted small">({timeLabel(r.since)}부터)</span>
            </li>
          ))}
        </ul>
      )}

      {d.kind === 'android' && mode !== 'tutor' && online && d.foregroundApp && !d.locked && (
        <div class="now-app">
          지금 화면: <b>{d.foregroundApp}</b>
        </div>
      )}

      {d.kind === 'windows' && mode !== 'tutor' && d.pc && <PcActivityView a={d.pc.activity} online={online} open={open} setOpen={setOpen} />}

      {mode !== 'tutor' && <AiAppsView d={d} />}

      {warnings.length > 0 && (
        <div class="alert err small">
          보호 기능 문제
          <ul>
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function PcActivityView({ a, online, open, setOpen }: { a: PcActivity; online: boolean; open: boolean; setOpen: (v: boolean) => void }) {
  const today = a.date === dateKey();
  const apps = today ? a.apps.slice(0, 6) : [];
  const max = Math.max(1, ...apps.map((x) => x.minutes));
  const total = today ? a.apps.reduce((s, x) => s + x.minutes, 0) : 0;
  const recent = today ? a.recent : [];
  return (
    <div class="pc-activity">
      {online && a.current && (
        <div class="now-app">
          {a.idleSec >= 300 ? (
            <span class="chip">자리 비움 {Math.round(a.idleSec / 60)}분</span>
          ) : (
            <span class="chip ok">사용 중</span>
          )}{' '}
          지금 맨 앞 창: <b>{a.current.label}</b>
          {a.current.title && <span class="muted"> — {a.current.title}</span>}
          <span class="muted small"> ({timeLabel(a.current.at)}부터)</span>
        </div>
      )}
      {apps.length > 0 && (
        <div class="usage">
          <div class="muted small">오늘 사용 {fmtMin(total)}</div>
          {apps.map((x) => (
            <div key={x.app} class="usage-row">
              <span class="usage-name" title={x.app}>
                {x.label}
              </span>
              <span class="usage-bar">
                <span style={{ width: `${Math.max(4, (x.minutes / max) * 100)}%` }} />
              </span>
              <span class="usage-min">{fmtMin(x.minutes)}</span>
            </div>
          ))}
        </div>
      )}
      {recent.length > 0 && (
        <div>
          <button class="btn ghost small" onClick={() => setOpen(!open)}>
            {open ? '창 기록 숨기기' : `최근 창 기록 보기 (${recent.length})`}
          </button>
          {open && (
            <ul class="events">
              {recent.map((r, i) => (
                <li key={i} class={r.blocked ? 'blocked' : ''}>
                  <span class="ev-time">{timeLabel(r.at)}</span>
                  {r.blocked && <span class="ev-tag bad">막음</span>}
                  <b>{r.label}</b> {r.title && <span class="muted">{r.title}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function fmtMin(m: number): string {
  if (m < 60) return `${Math.round(m)}분`;
  const h = Math.floor(m / 60);
  const r = Math.round(m % 60);
  return r ? `${h}시간 ${r}분` : `${h}시간`;
}
