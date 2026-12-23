import { useEffect, useState } from 'preact/hooks';
import { useApp } from '../state';
import { DeviceIcon, Icon } from '../icons';
import type { AppEvent, Exam, ItemProgressSummary, RewardGoal, Schedule, ScheduleItem, Submission } from '../types';
import { KIND_LABEL } from '../types';
import { bigDate, dateKey, daysUntil, ddayLabel, mdLabel, randomId, timeLabel, toMinutes, sortItems, upcomingExams } from '../util';
import { subClass } from '../subjects';
import { useUnsaved } from '../unsaved';
import { AiDetails, ItemStateChip, PhotoView, StatusChip, VerdictBadge } from '../components';
import { DevicesCard } from './Devices';
import { rewardProgress, todayStatus, usePastStreak, type RewardProgress, type TodayStatus } from '../outcomes';

/** 기록 한 줄 앞의 작은 글자 표시 [글자, 색] */
const EVENT_TAG: Record<string, [string, string]> = {
  lock: ['잠금', 'bad'],
  unlock: ['해제', 'ok'],
  pin_unlock: ['PIN 해제', 'warn'],
  distraction: ['오락', 'warn'],
  tamper: ['보호', 'bad'],
  protection: ['보호', 'bad'],
  unlock_request: ['해제 요청', 'warn'],
  schedule_submitted: ['일과표', ''],
  schedule_edited: ['일정 수정', ''],
  app_started: ['연결', 'ok'],
  unpaired: ['연결 끊김', 'bad'],
  missed: ['놓침', 'warn'],
  started: ['시작', ''],
};

/** 기기가 보낸 기록 글의 꾸밈 이모지를 뺀다 (태그·기기 아이콘이 따로 있어서). 예전 기기 글에도 붙어 있어 화면에서 지운다 */
export const stripEmoji = (t: string) =>
  t.replace(/\s*(?:\p{Extended_Pictographic}\uFE0F?)+\s*/gu, (_m, off: number) => (off === 0 ? '' : ' ')).replace(/ {2,}/g, ' ').trim();

export function Dashboard() {
  const { db, devices, command, toast, go, settings } = useApp();
  const today = dateKey();
  const [schedule, setSchedule] = useState<Schedule | null | undefined>(undefined); // undefined = 불러오는 중
  const [subs, setSubs] = useState<Submission[]>([]);
  const [events, setEvents] = useState<AppEvent[] | null>(null);
  const [allEvents, setAllEvents] = useState(false);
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

  const needsLook = subs.filter((s) => s.status === 'escalated' || s.status === 'flagged' || (s.type === 'schedule' && s.status === 'submitted'));
  // 이미 풀린 기기의 요청은 빼고, 기기마다 마지막 것만
  const unlockReqs = devices
    .filter((d) => d.locked)
    .flatMap((d) => (events ?? []).find((e) => e.type === 'unlock_request' && e.deviceId === d.id && Date.now() - e.at < 3 * 3600_000) ?? []);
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
  const pastStreakN = usePastStreak(db, today, command);
  const todayTs = todayStatus(items.filter((it) => it.requirePhoto || it.kind === 'quiz').map((it) => states.get(it.id) ?? ''));
  const reward = pastStreakN === null ? null : rewardProgress(settings.reward, pastStreakN, todayTs);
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
      <h2 class="page-title">
        {bigDate(today).ymd}
        <small>{bigDate(today).dow}</small>
      </h2>

      {items.length > 0 && (
        <TodaySummary
          items={items}
          states={states}
          pastStreak={pastStreakN}
          distractions={totalDistractions}
          attention={needsLook.length + unlockReqs.length}
          onReview={() =>
            needsLook.length || !unlockReqs.length ? go('review', { date: today }) : document.querySelector('.attention')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          }
        />
      )}

      {/* 넓은 화면(아이패드 가로)에서는 메모와 시험을 나란히 */}
      <div class="duo">
        <MemoCard key={today} schedule={schedule} today={today} />
        <div class="stack">
          <ExamsCard />
          <RewardCard progress={reward} today={todayTs} />
        </div>
      </div>

      <DevicesCard />

      {/* 확인 필요 */}
      {(needsLook.length > 0 || unlockReqs.length > 0) && (
        <section class="card attention">
          <h3>확인해 주세요</h3>
          {unlockReqs.map((e) => (
            <div key={e.id} class="attn-row">
              <span class="ev-tag warn">해제 요청</span> {timeLabel(e.at)} “{stripEmoji(e.text)}”
            </div>
          ))}
          {unlockReqs.length > 0 && (
            <button class="btn primary" disabled={busy} onClick={() => act(() => db.forgiveAll(), '잠금을 모두 풀었어요')}>
              잠금 모두 풀기
            </button>
          )}
          {needsLook.map((s) => (
            <div key={s.id} class="attn-row">
              <StatusChip status={s.status} /> {s.type === 'schedule' ? '학생이 새 일과표를 올렸어요' : s.data.title}{' '}
              <span class="muted small">{timeLabel(s.createdAt)}</span>
            </div>
          ))}
          {needsLook.length > 0 && (
            <button class="btn" onClick={() => go('review', { date: today })}>
              제출물 보러 가기
            </button>
          )}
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
        {schedule === undefined && <div class="muted">불러오는 중…</div>}
        {schedule !== undefined && items.length === 0 && (
          <div class="empty">
            오늘 일과표가 아직 없어요.
            <br />
            <button class="btn primary" onClick={() => go('schedule', { date: today })}>
              일과표 입력하기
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
              busy={busy}
              onExempt={() => act(() => db.exemptItem(today, it.id), '이 일정은 인증을 면제했어요')}
            />
          ))}
        </div>
      </section>

      {/* 기록 */}
      <section class="card">
        <h3>오늘 기록</h3>
        {!events && <div class="muted">불러오는 중…</div>}
        {events?.length === 0 && <div class="muted">아직 기록이 없어요.</div>}
        <ul class="events">
          {(events ?? []).slice(0, allEvents ? undefined : 40).map((e) => {
            const dev = e.deviceId && devices.length > 1 ? deviceById.get(e.deviceId) : undefined;
            return (
              <li key={e.id}>
                <span class="ev-time">{timeLabel(e.at)}</span>
                {EVENT_TAG[e.type] && <span class={`ev-tag ${EVENT_TAG[e.type][1]}`}>{EVENT_TAG[e.type][0]}</span>}
                {dev && (
                  <span class="ev-dev" title={dev.name}>
                    <DeviceIcon d={dev} size={14} />
                  </span>
                )}
                <span class="ev-text">{stripEmoji(e.text)}</span>
              </li>
            );
          })}
        </ul>
        {!allEvents && events && events.length > 40 && (
          <button class="btn ghost small" onClick={() => setAllEvents(true)}>
            {events.length - 40}개 더 보기
          </button>
        )}
      </section>
    </div>
  );
}

/** 📌 오늘 메모: 학생 태블릿·아이폰 첫 화면 맨 위에 보이는 한마디 (오늘 일과표의 note) */
function MemoCard({ schedule, today }: { schedule: Schedule | null | undefined; today: string }) {
  const { db, toast, person } = useApp();
  const cur = (schedule?.note ?? '').trim();
  const [text, setText] = useState(cur);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setText(cur);
  }, [cur, dirty]);
  const save = async (v: string) => {
    const note = v.trim().slice(0, 200);
    try {
      // 일정은 그대로 두고 메모만 바꾼다. 오늘 일정이 없으면 메모만 있는 날로 만든다 (사진 일과표 올리기에는 영향 없음)
      const base: Schedule = schedule ?? { date: today, items: [], note: '', source: 'manager', paperSubmissionId: '', updatedAt: 0 };
      await db.saveSchedule({ ...base, date: today, note, source: 'manager' });
      setDirty(false);
      setText(note);
      toast(note ? `${person?.name ?? '학생'} 첫 화면 맨 위에 보여요` : '메모를 지웠어요');
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  // 일과표를 아직 못 받았는데 저장하면 빈 일과표로 덮어쓴다
  const changed = schedule !== undefined && text.trim() !== cur;
  useUnsaved(dirty && text.trim() !== cur);
  return (
    <section class="card memo-edit">
      <div class="card-head">
        <h3>오늘 메모</h3>
        {cur && <span class="chip ok">학생 화면에 보이는 중</span>}
      </div>
      <textarea
        class="memo-text"
        rows={3}
        value={text}
        maxLength={200}
        placeholder="예) 오늘은 수학 오답 꼭 다시 보기!"
        aria-label="오늘 메모"
        onInput={(e) => {
          setText((e.target as HTMLTextAreaElement).value);
          setDirty(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            if (changed) save(text);
          }
        }}
      />
      <div class="row memo-actions">
        <button class="btn primary" disabled={!changed} onClick={() => save(text)}>
          {cur ? '고치기' : '보내기'}
        </button>
        {cur && (
          <button class="btn ghost" onClick={() => confirm('메모를 지울까요?') && save('')}>
            지우기
          </button>
        )}
      </div>
      {!cur && <div class="muted small">학생 태블릿·아이폰 첫 화면 맨 위에 보여요.</div>}
    </section>
  );
}

/** 다가오는 시험: 넣으면 학생 화면에 D-day 로 보인다 */
function ExamsCard() {
  const { db, settings, toast, person } = useApp();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [date, setDate] = useState('');
  const list = upcomingExams(settings.exams);
  const save = async (exams: Exam[], ok: string) => {
    try {
      await db.saveSettings({ ...settings, exams });
      toast(ok);
      return true;
    } catch (e) {
      toast((e as Error).message, 'err');
      return false;
    }
  };
  const add = async () => {
    if (!name.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return toast('시험 이름과 날짜를 넣어 주세요', 'err');
    if (daysUntil(date) < 0) return toast('오늘이나 그 뒤 날짜를 골라 주세요', 'err');
    // 지난 시험은 이참에 정리한다
    const keep = (settings.exams ?? []).filter((e) => daysUntil(e.date) >= 0);
    if (await save([...keep, { id: randomId(8), name: name.trim().slice(0, 30), date }], `넣었어요. ${person?.name ?? '학생'} 화면에 ${ddayLabel(daysUntil(date))} 로 보여요`)) {
      setName('');
      setDate('');
      setOpen(false);
    }
  };
  return (
    <section class="card exams-card">
      <div class="card-head">
        <h3>다가오는 시험</h3>
        <button class="btn ghost small" onClick={() => setOpen(!open)}>
          {open ? '닫기' : '＋ 시험 넣기'}
        </button>
      </div>
      {list.length === 0 && !open && <div class="muted small">시험 날짜를 넣으면 학생 태블릿·아이폰 첫 화면에 「기말고사 D-12」처럼 보이고, 하루 정리·주간 리포트에도 들어가요.</div>}
      {list.length > 0 && (
        <div class="exam-list">
          {list.map((e) => (
            <div class={`exam ${e.left <= 7 ? 'soon' : ''}`} key={e.id}>
              <span class="exam-d">{ddayLabel(e.left)}</span>
              <span class="exam-name">{e.name}</span>
              <span class="muted small">{mdLabel(e.date)}</span>
              <button
                class="btn ghost small"
                aria-label={`${e.name} 지우기`}
                onClick={() => confirm(`「${e.name}」 시험을 지울까요?`) && save((settings.exams ?? []).filter((x) => x.id !== e.id), '지웠어요')}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ))}
        </div>
      )}
      {open && (
        <div class="row wrap exam-form">
          <input
            placeholder="예) 기말고사, 수학 단원평가"
            aria-label="시험 이름"
            value={name}
            maxLength={30}
            onInput={(e) => setName((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && void add()}
          />
          <input type="date" aria-label="시험 날짜" value={date} min={dateKey()} onInput={(e) => setDate((e.target as HTMLInputElement).value)} />
          <button class="btn primary" onClick={add}>
            넣기
          </button>
        </div>
      )}
    </section>
  );
}

const REWARD_DAYS = [3, 5, 7, 10, 14, 21, 30];

/** 🎁 보상 목표: 「N일 연속 다 하면 ○○」. 학생 첫 화면에 진행(4/7)이 보이고, 달성한 날 하루 마무리 알림에 들어간다 */
function RewardCard({ progress, today }: { progress: RewardProgress | null; today: TodayStatus }) {
  const { db, settings, toast, person } = useApp();
  const goal: RewardGoal = settings.reward ?? { days: 7, text: '' };
  const on = goal.text.trim() !== '' && goal.days >= 2;
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState(goal.days >= 2 ? goal.days : 7);
  const [text, setText] = useState(goal.text);
  useEffect(() => {
    if (open) return;
    setDays(goal.days >= 2 ? goal.days : 7);
    setText(goal.text);
  }, [goal.days, goal.text, open]);
  const name = person?.name ?? '학생';
  const save = async (reward: RewardGoal, ok: string) => {
    try {
      await db.saveSettings({ ...settings, reward });
      toast(ok);
      setOpen(false);
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  };
  const submit = () => {
    const t = text.trim().slice(0, 40);
    if (!t) return toast('받을 것을 적어 주세요', 'err');
    void save({ days, text: t }, `${name} 첫 화면에 「${days}일 연속 다 하면 ${t}」로 보여요`);
  };
  return (
    <section class="card reward-card">
      <div class="card-head">
        <h3>보상 목표</h3>
        <button class="btn ghost small" onClick={() => setOpen(!open)}>
          {open ? '닫기' : on ? '바꾸기' : '＋ 정하기'}
        </button>
      </div>
      {!open && !on && (
        <div class="muted small">「7일 연속 다 하면 주말에 게임 1시간」처럼 정해 두면 {name} 첫 화면에 진행(4/7)이 보이고, 달성한 날 하루 마무리 알림으로 알려 줘요.</div>
      )}
      {!open && on && (
        <div class="reward-now">
          <div class="reward-goal">
            <b>{goal.days}일 연속</b> 다 하면 「{goal.text.trim()}」
          </div>
          {progress?.reached ? (
            <div class="reward-hit">🎉 {today === 'complete' ? '오늘' : '어제'} {progress.need}일 연속 달성! 챙겨 주세요</div>
          ) : progress ? (
            <>
              <div class="progress">
                <span style={{ width: `${Math.round((progress.have / progress.need) * 100)}%` }} />
              </div>
              <div class="muted small">
                {progress.have}/{progress.need}일 · {progress.need - progress.have}일 남았어요 (오늘 포함)
              </div>
            </>
          ) : null}
        </div>
      )}
      {open && (
        <div class="reward-form">
          <div class="seg small wrap" role="group" aria-label="며칠 연속">
            {REWARD_DAYS.map((d) => (
              <button key={d} class={d === days ? 'on' : ''} onClick={() => setDays(d)}>
                {d}일
              </button>
            ))}
          </div>
          <div class="row memo-form">
            <input
              value={text}
              maxLength={40}
              placeholder="받을 것 (예: 주말에 게임 1시간)"
              aria-label="받을 것"
              onInput={(e) => setText((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.isComposing && submit()}
            />
            <button class="btn primary" disabled={!text.trim()} onClick={submit}>
              저장
            </button>
          </div>
          <div class="row reward-foot">
            <span class="muted small">할 일(사진 인증·퀴즈)을 다 한 날이 {days}일 이어지면 달성이에요. 그 뒤 {days * 2}일째에 또 달성.</span>
            {on && (
              <button class="btn ghost small" onClick={() => confirm('보상 목표를 끌까요?') && save({ days: goal.days, text: '' }, '보상 목표를 껐어요')}>
                끄기
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

/** 오늘 한눈에: 인증 진행률 · 지금 할 일 · 확인할 것 · 오락 시도 */
function TodaySummary({
  items,
  states,
  pastStreak,
  distractions,
  attention,
  onReview,
}: {
  items: ScheduleItem[];
  states: Map<string, string>;
  pastStreak: number | null;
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
  const ts = todayStatus(need.map((it) => states.get(it.id) ?? ''));
  const streakLine =
    pastStreak === null
      ? null
      : ts === 'complete'
        ? { text: `🔥 ${pastStreak + 1}일 연속 다 함`, tone: 'fire' }
        : ts === 'broken'
          ? pastStreak > 0
            ? { text: `연속 ${pastStreak}일 끊김`, tone: 'sad' }
            : null
          : pastStreak > 0
            ? { text: `🔥 어제까지 ${pastStreak}일 연속`, tone: 'fire' }
            : null;
  return (
    <div class="stats">
      <div class={`stat ${need.length > 0 && done === need.length ? 'ok' : ''}`}>
        <span class="stat-label">오늘 인증</span>
        <span class="stat-val">
          {done}
          <small>/ {need.length}</small>
        </span>
        <div class="progress">
          <span style={{ width: `${pct}%` }} />
        </div>
        <span class="stat-sub">{late > 0 ? `늦은 인증 ${late}개` : need.length === 0 ? '인증할 일정 없음' : `${pct}% 했어요`}</span>
        {streakLine && <span class={`stat-sub streak-sub ${streakLine.tone}`}>{streakLine.text}</span>}
      </div>
      <div class="stat">
        <span class="stat-label">지금</span>
        <span class="stat-now">{cur ? cur.title : next ? '쉬는 중' : '오늘 일정 끝'}</span>
        <span class="stat-sub">{cur ? `${cur.start} ~ ${cur.end}` : next ? `다음 ${next.start} ${next.title}` : '수고했어요'}</span>
      </div>
      <button class={`stat ${attention > 0 ? 'warn' : ''}`} onClick={onReview}>
        <span class="stat-label">확인할 것</span>
        <span class="stat-val">{attention}</span>
        <span class="stat-sub">{attention > 0 ? '보러 가기 →' : '지금은 없어요'}</span>
      </button>
      <div class={`stat ${distractions > 0 ? 'bad' : 'ok'}`}>
        <span class="stat-label">오락 시도</span>
        <span class="stat-val">
          {distractions}
          <small>번</small>
        </span>
        <span class="stat-sub">{distractions > 0 ? '아래 「오늘 기록」에서 봐요' : '깨끗해요'}</span>
      </div>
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
  busy,
  onExempt,
}: {
  item: ScheduleItem;
  state: string;
  subs: Submission[];
  distractions: number;
  busy: boolean;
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
      <span class={`sub-bar ${subClass(item)}`} />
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
            복습 퀴즈 {quiz.data.quiz.score}/{quiz.data.quiz.total}
          </div>
        )}
        {needs && !['done', 'exempt', 'upcoming'].includes(state) && (
          <button class="btn ghost small" disabled={busy} onClick={onExempt}>
            인증 면제
          </button>
        )}
      </div>
    </div>
  );
}
