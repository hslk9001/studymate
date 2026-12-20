import { useEffect, useState } from 'preact/hooks';
import { useApp, isOnline } from '../state';
import type { AppEvent, Schedule, ScheduleItem, Submission, LockReason } from '../types';
import { KIND_LABEL } from '../types';
import { agoLabel, dateKey, dateLabel, timeLabel, toMinutes, sortItems } from '../util';
import { AiDetails, ItemStateChip, PhotoView, StatusChip, VerdictBadge } from '../components';

const LOCK_LABEL: Record<LockReason['type'], string> = {
  manual: '형이 잠금',
  missing_photo: '인증 사진 안 냄',
  rejected: '형이 반려 → 다시 인증 필요',
  escalated: 'AI가 계속 반려 → 형 확인 필요',
  quiz: '복습 퀴즈 안 품',
  distraction: '공부 시간에 딴짓',
};

const EVENT_ICON: Record<string, string> = {
  lock: '🔒',
  unlock: '🔓',
  pin_unlock: '🔑',
  distraction: '🎮',
  tamper: '🚨',
  protection: '🚨',
  unlock_request: '🙏',
  schedule_submitted: '🗓️',
  app_started: '📱',
  missed: '⏰',
  started: '▶️',
};

export function Dashboard() {
  const { db, device, command, settings, toast, go } = useApp();
  const today = dateKey();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [lockMsg, setLockMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const u1 = db.watchSchedule(today, setSchedule);
    const u2 = db.watchSubmissions(today, setSubs);
    const u3 = db.watchEvents(today, setEvents);
    return () => {
      u1();
      u2();
      u3();
    };
  }, [db, today]);

  const online = isOnline(device);
  const p = device?.protections;
  const protWarnings: string[] = [];
  if (device && p) {
    if (!p.accessibility) protWarnings.push('접근성 서비스 꺼짐 (잠금/딴짓 차단이 동작 안 함)');
    if (!p.deviceAdmin) protWarnings.push('기기 관리자 해제됨 (앱 삭제 가능)');
    if (!p.overlay) protWarnings.push('"다른 앱 위에 표시" 권한 꺼짐');
    if (!p.notifications) protWarnings.push('알림 꺼짐');
    if (!p.exactAlarm) protWarnings.push('정확한 알람 권한 꺼짐 (알림이 늦을 수 있음)');
    if (!p.batteryOptIgnored) protWarnings.push('배터리 최적화 예외 아님 (앱이 꺼질 수 있음)');
    if (p.autoTime === false) protWarnings.push('자동 날짜/시간 꺼짐 (앱은 서버 시간으로 보정해요)');
    if (device.clockSkewSec && Math.abs(device.clockSkewSec) > 120)
      protWarnings.push(`태블릿 시계가 ${Math.round(Math.abs(device.clockSkewSec) / 60)}분 틀려요 (시간을 바꾼 것 같아요)`);
  }

  const needsLook = subs.filter((s) => s.status === 'escalated' || s.status === 'flagged' || (s.type === 'schedule' && s.status === 'submitted'));
  const unlockReqs = events.filter((e) => e.type === 'unlock_request' && Date.now() - e.at < 3 * 3600_000);
  const items = sortItems(schedule?.items ?? []);
  const deviceToday = device?.today?.date === today ? device.today.items : {};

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

  return (
    <div class="page">
      <h2 class="page-title">{dateLabel(today)}</h2>

      {/* 기기 & 잠금 */}
      <section class={`card lockcard ${device?.locked ? 'is-locked' : ''}`}>
        <div class="lock-head">
          <div>
            <div class="big">{device?.locked ? '🔒 태블릿 잠김' : online ? '🟢 태블릿 사용 중' : '⚪ 태블릿 연결 안 됨'}</div>
            <div class="muted small">
              마지막 연결 {agoLabel(device?.lastSeen ?? 0)}
              {device && ` · 배터리 ${device.battery}%${device.charging ? ' (충전 중)' : ''}`}
              {device?.appVersion && ` · 앱 ${device.appVersion}`}
            </div>
            {device && device.pinOverrideUntil > Date.now() && (
              <div class="alert warn small">🔑 엄마 PIN으로 {timeLabel(device.pinOverrideUntil)}까지 잠금이 풀려 있어요.</div>
            )}
          </div>
        </div>
        {device?.locked && device.lockReasons.length > 0 && (
          <ul class="lock-reasons">
            {device.lockReasons.map((r, i) => (
              <li key={i}>
                <b>{LOCK_LABEL[r.type] ?? r.type}</b>
                {r.title && ` · ${r.title}`} <span class="muted small">({timeLabel(r.since)}부터)</span>
              </li>
            ))}
          </ul>
        )}
        {command.manualLock.locked && !device?.locked && (
          <div class="alert small">잠금 명령을 보냈어요. 태블릿이 받으면(최대 30초) 잠겨요.</div>
        )}
        <div class="lock-actions">
          <input
            placeholder={`잠금 화면에 보일 말 (예: ${settings.studentName}, 영어 단어 다시 해)`}
            value={lockMsg}
            onInput={(e) => setLockMsg((e.target as HTMLInputElement).value)}
          />
          <div class="row">
            <button
              class="btn danger"
              disabled={busy}
              onClick={() => act(() => db.setManualLock(true, lockMsg.trim()), '잠금 명령을 보냈어요')}
            >
              🔒 지금 잠그기
            </button>
            <button class="btn primary" disabled={busy} onClick={() => act(() => db.forgiveAll(), '잠금을 모두 풀었어요')}>
              🔓 잠금 모두 풀기
            </button>
          </div>
          <p class="muted small">
            「잠금 모두 풀기」는 형이 건 잠금과 자동 잠금(미인증·딴짓)을 한 번에 풀어요. 이미 지난 일정의 인증은 면제 처리돼요.
          </p>
        </div>
        {protWarnings.length > 0 && (
          <div class="alert err">
            🚨 보호 기능 문제
            <ul>
              {protWarnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        )}
        {!device && (
          <div class="alert">
            아직 태블릿이 연결되지 않았어요. <a onClick={() => go('settings')}>설정 → 태블릿 연결</a>에서 QR을 보여 주세요.
          </div>
        )}
      </section>

      {/* 확인 필요 */}
      {(needsLook.length > 0 || unlockReqs.length > 0) && (
        <section class="card attention">
          <h3>👀 확인해 주세요</h3>
          {unlockReqs.map((e) => (
            <div key={e.id} class="attn-row">
              🙏 {timeLabel(e.at)} 잠금 해제 요청: “{e.text}”
            </div>
          ))}
          {needsLook.map((s) => (
            <div key={s.id} class="attn-row">
              <StatusChip status={s.status} /> {s.type === 'schedule' ? '동생이 새 일과표를 올렸어요' : s.data.title}{' '}
              <span class="muted small">{timeLabel(s.createdAt)}</span>
            </div>
          ))}
          <button class="btn" onClick={() => go('review', { date: today })}>
            제출물 보러 가기
          </button>
        </section>
      )}

      {/* 오늘 일정 */}
      <section class="card">
        <div class="card-head">
          <h3>오늘 일정</h3>
          <button class="btn ghost small" onClick={() => go('schedule', { date: today })}>
            편집
          </button>
        </div>
        {items.length === 0 && (
          <div class="empty">
            오늘 일과표가 아직 없어요.
            <br />
            <button class="btn primary" onClick={() => go('schedule', { date: today })}>
              📷 일과표 입력하기
            </button>
          </div>
        )}
        <div class="timeline">
          {items.map((it) => (
            <TimelineRow
              key={it.id}
              item={it}
              state={itemState(it, deviceToday[it.id]?.state, subs, command.reviews[`${today}_${it.id}`]?.status)}
              subs={subs.filter((s) => s.itemId === it.id)}
              distractions={deviceToday[it.id]?.distractions ?? 0}
              onExempt={() => act(() => db.exemptItem(today, it.id), '이 일정은 인증을 면제했어요')}
            />
          ))}
        </div>
      </section>

      {/* 기록 */}
      <section class="card">
        <h3>오늘 기록</h3>
        {events.length === 0 && <div class="muted">아직 기록이 없어요.</div>}
        <ul class="events">
          {events.slice(0, 40).map((e) => (
            <li key={e.id}>
              <span class="ev-time">{timeLabel(e.at)}</span> {EVENT_ICON[e.type] ?? '•'} {e.text}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function itemState(it: ScheduleItem, deviceState: string | undefined, subs: Submission[], review?: string): string {
  if (review === 'exempt') return 'exempt';
  if (review === 'approved') return 'done';
  if (deviceState) return deviceState;
  const needs = it.requirePhoto || it.kind === 'quiz';
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  if (mins < toMinutes(it.start)) return 'upcoming';
  if (mins < toMinutes(it.end)) return 'active';
  if (!needs) return 'free';
  const mine = subs.filter((s) => s.itemId === it.id);
  if (mine.some((s) => ['submitted', 'flagged', 'approved'].includes(s.status))) return 'done';
  if (mine.some((s) => s.status === 'escalated')) return 'escalated';
  return 'awaiting';
}

function TimelineRow({
  item,
  state,
  subs,
  distractions,
  onExempt,
}: {
  item: ScheduleItem;
  state: string;
  subs: Submission[];
  distractions: number;
  onExempt: () => void;
}) {
  const latest = subs.find((s) => s.type === 'photo');
  const quiz = subs.find((s) => s.type === 'quiz');
  const needs = item.requirePhoto || item.kind === 'quiz';
  return (
    <div class={`tl-row state-${state}`}>
      <div class="tl-time">
        {item.start}
        <br />
        <span class="muted">{item.end}</span>
      </div>
      <div class="tl-body">
        <div class="tl-title">
          <b>{item.title}</b> <span class="muted small">{KIND_LABEL[item.kind]}</span>{' '}
          {needs ? <ItemStateChip state={state} /> : <span class="chip">인증 없음</span>}
          {distractions > 0 && <span class="chip warn">딴짓 시도 {distractions}회</span>}
        </div>
        {item.detail && <div class="muted small">{item.detail}</div>}
        {latest && (
          <div class="tl-sub">
            <PhotoView b64={latest.photo} alt={item.title} />
            <div>
              <div>
                <StatusChip status={latest.status} /> <VerdictBadge ai={latest.data.ai} />{' '}
                <span class="muted small">
                  {timeLabel(latest.createdAt)} · {latest.data.attempt}번째 시도
                </span>
              </div>
              <AiDetails sub={latest} />
            </div>
          </div>
        )}
        {quiz?.data.quiz && (
          <div class="small">
            🧠 복습 퀴즈 {quiz.data.quiz.score}/{quiz.data.quiz.total}
          </div>
        )}
        {needs && !['done', 'exempt', 'upcoming'].includes(state) && (
          <button class="btn ghost small" onClick={onExempt}>
            인증 면제
          </button>
        )}
      </div>
    </div>
  );
}
