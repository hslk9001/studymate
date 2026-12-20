import { useEffect, useState } from 'preact/hooks';
import { useApp, deviceIcon } from '../state';
import type { AppEvent, ItemProgressSummary, Schedule, ScheduleItem, Submission } from '../types';
import { KIND_LABEL } from '../types';
import { dateKey, dateLabel, timeLabel, toMinutes, sortItems } from '../util';
import { AiDetails, ItemStateChip, PhotoView, StatusChip, VerdictBadge } from '../components';
import { DevicesCard } from './Devices';

const EVENT_ICON: Record<string, string> = {
  lock: '🔒',
  unlock: '🔓',
  pin_unlock: '🔑',
  distraction: '🎮',
  tamper: '🚨',
  protection: '🚨',
  unlock_request: '🙏',
  schedule_submitted: '🗓️',
  schedule_edited: '✏️',
  app_started: '✅',
  unpaired: '✂️',
  missed: '⏰',
  started: '▶️',
};

export function Dashboard() {
  const { db, devices, command, toast, go } = useApp();
  const today = dateKey();
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [events, setEvents] = useState<AppEvent[]>([]);
  const [, setBusy] = useState(false);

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

  const needsLook = subs.filter((s) => s.status === 'escalated' || s.status === 'flagged' || (s.type === 'schedule' && s.status === 'submitted'));
  const unlockReqs = events.filter((e) => e.type === 'unlock_request' && Date.now() - e.at < 3 * 3600_000);
  const items = sortItems(schedule?.items ?? []);
  // 일정 진행 상황은 태블릿이 계산한다. 딴짓 횟수는 모든 기기를 더한다.
  // 일정 진행은 태블릿 → 학생 웹 → PC 순서로 믿는다
  const tablet =
    devices.find((d) => d.kind === 'android' && d.today?.date === today) ?? devices.find((d) => d.kind === 'web' && d.today?.date === today);
  const deviceToday: Record<string, ItemProgressSummary> = tablet?.today.items ?? {};
  const distractionsOf = (itemId: string) =>
    devices.reduce((n, d) => n + (d.today?.date === today ? d.today.items[itemId]?.distractions ?? 0 : 0), 0);
  const deviceById = new Map(devices.map((d) => [d.id, d]));
  const states = new Map(items.map((it) => [it.id, itemState(it, deviceToday[it.id]?.state, subs, command.reviews[`${today}_${it.id}`]?.status)]));
  const totalDistractions = devices.reduce(
    (n, d) => n + (d.today?.date === today ? Object.values(d.today.items ?? {}).reduce((a, x) => a + (x?.distractions ?? 0), 0) : 0),
    0,
  );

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

      {items.length > 0 && (
        <TodaySummary
          items={items}
          states={states}
          distractions={totalDistractions}
          attention={needsLook.length + unlockReqs.length}
          onReview={() => go('review', { date: today })}
        />
      )}

      <DevicesCard />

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
              state={states.get(it.id) ?? 'upcoming'}
              subs={subs.filter((s) => s.itemId === it.id)}
              distractions={distractionsOf(it.id)}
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
          {events.slice(0, 40).map((e) => {
            const dev = e.deviceId && devices.length > 1 ? deviceById.get(e.deviceId) : undefined;
            return (
              <li key={e.id}>
                <span class="ev-time">{timeLabel(e.at)}</span> {EVENT_ICON[e.type] ?? '•'}{' '}
                {dev && <span class="chip">{deviceIcon(dev)}</span>}{' '}
                {/* 기기 표시가 있으면 글 앞의 기기 그림은 뺀다 */}
                {dev ? e.text.replace(/^(💻|📱)\s*/u, '') : e.text}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

/** 오늘 한눈에: 인증 진행률 · 지금 할 일 · 확인할 것 · 오락 시도 */
function TodaySummary({
  items,
  states,
  distractions,
  attention,
  onReview,
}: {
  items: ScheduleItem[];
  states: Map<string, string>;
  distractions: number;
  attention: number;
  onReview: () => void;
}) {
  const d = new Date();
  const nowM = d.getHours() * 60 + d.getMinutes();
  const need = items.filter((it) => it.requirePhoto || it.kind === 'quiz');
  const done = need.filter((it) => ['done', 'exempt'].includes(states.get(it.id) ?? '')).length;
  const late = need.filter(
    (it) => ['missed', 'escalated', 'awaiting', 'rejected'].includes(states.get(it.id) ?? '') && toMinutes(it.end) <= nowM,
  ).length;
  const cur = items.find((it) => toMinutes(it.start) <= nowM && nowM < toMinutes(it.end));
  const next = items.find((it) => toMinutes(it.start) > nowM);
  const pct = need.length ? Math.round((done / need.length) * 100) : 0;
  return (
    <div class="stats">
      <div class={`stat ${need.length > 0 && done === need.length ? 'ok' : ''}`}>
        <span class="stat-label">📸 오늘 인증</span>
        <span class="stat-val">
          {done}
          <small>/ {need.length}</small>
        </span>
        <div class="progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <span class="stat-sub">{late > 0 ? `늦은 인증 ${late}개` : need.length === 0 ? '인증할 일정 없음' : `${pct}% 했어요`}</span>
      </div>
      <div class="stat">
        <span class="stat-label">⏱️ 지금</span>
        <span class="stat-now">{cur ? `${KIND_EMOJI[cur.kind] ?? '📌'} ${cur.title}` : next ? '쉬는 중' : '오늘 일정 끝'}</span>
        <span class="stat-sub">{cur ? `${cur.start} ~ ${cur.end}` : next ? `다음 ${next.start} ${next.title}` : '수고했어요'}</span>
      </div>
      <button class={`stat ${attention > 0 ? 'warn' : ''}`} onClick={onReview}>
        <span class="stat-label">👀 확인할 것</span>
        <span class="stat-val">{attention}</span>
        <span class="stat-sub">{attention > 0 ? '제출물 보러 가기 →' : '지금은 없어요'}</span>
      </button>
      <div class={`stat ${distractions > 0 ? 'bad' : 'ok'}`}>
        <span class="stat-label">🎮 오락 시도</span>
        <span class="stat-val">
          {distractions}
          <small>번</small>
        </span>
        <span class="stat-sub">{distractions > 0 ? '아래 「오늘 기록」에서 봐요' : '깨끗해요'}</span>
      </div>
    </div>
  );
}

const KIND_EMOJI: Record<string, string> = { study: '📘', quiz: '🧠', meal: '🍚', rest: '☕', sleep: '😴', sick: '🤒', other: '📌' };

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
          {distractions > 0 && <span class="chip warn">오락 시도 {distractions}회</span>}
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
