import { useEffect, useState } from 'preact/hooks';
import { useApp } from '../state';
import type { Schedule, Submission } from '../types';
import { KIND_LABEL } from '../types';
import { dateLabel, timeLabel } from '../util';
import { AiDetails, DateNav, PhotoView, StatusChip, VerdictBadge } from '../components';
import { Icon } from '../icons';

export function Review({ initialDate }: { initialDate: string }) {
  const { db } = useApp();
  const [date, setDate] = useState(initialDate);
  const [subs, setSubs] = useState<Submission[]>([]);
  const [showAttempts, setShowAttempts] = useState(false);

  useEffect(() => db.watchSubmissions(date, setSubs), [db, date]);

  const visible = showAttempts ? subs : subs.filter((s) => s.status !== 'ai_rejected');
  const hidden = subs.length - visible.length;

  return (
    <div class="page">
      <DateNav date={date} onChange={setDate} />
      <div class="row">
        <label class="toggle">
          <input type="checkbox" checked={showAttempts} onChange={(e) => setShowAttempts((e.target as HTMLInputElement).checked)} />
          AI가 반려한 사진도 보기 {hidden > 0 && !showAttempts ? `(${hidden}장)` : ''}
        </label>
      </div>
      {visible.length === 0 && <div class="card empty">{dateLabel(date)}에 제출된 것이 없어요.</div>}
      {visible.map((s) =>
        s.type === 'schedule' ? <ScheduleSubmission key={s.id} sub={s} /> : s.type === 'quiz' ? <QuizCard key={s.id} sub={s} /> : <PhotoCard key={s.id} sub={s} />,
      )}
    </div>
  );
}

function ReviewButtons({ sub }: { sub: Submission }) {
  const { db, toast } = useApp();
  const [comment, setComment] = useState(sub.data.managerComment ?? '');
  const [busy, setBusy] = useState(false);
  async function go(status: 'approved' | 'rejected' | 'exempt') {
    if (status === 'rejected' && !comment.trim()) {
      if (!confirm('반려 이유를 안 적었어요. 그래도 반려할까요? (학생 태블릿이 바로 잠기고 다시 인증해야 해요)')) return;
    }
    setBusy(true);
    try {
      await db.review(sub, status, comment.trim());
      toast(status === 'approved' ? '승인했어요' : status === 'rejected' ? '반려했어요. 태블릿이 다시 인증을 요구해요.' : '면제했어요');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div class="review-actions">
      <input placeholder="학생에게 남길 말 (선택)" value={comment} onInput={(e) => setComment((e.target as HTMLInputElement).value)} />
      <div class="row">
        <button class="btn primary" disabled={busy} onClick={() => go('approved')}>
          승인
        </button>
        <button class="btn danger" disabled={busy} onClick={() => go('rejected')}>
          반려 (다시 하게 하기)
        </button>
        <button class="btn ghost" disabled={busy} onClick={() => go('exempt')}>
          면제
        </button>
      </div>
    </div>
  );
}

function PhotoCard({ sub }: { sub: Submission }) {
  const decided = ['approved', 'rejected', 'exempt'].includes(sub.status);
  return (
    <section class={`card sub-card st-${sub.status}`}>
      <div class="sub-head">
        <div>
          <b>{sub.data.title}</b> <span class="muted small">{sub.data.subject}</span>
        </div>
        <div class="muted small">
          {timeLabel(sub.createdAt)} · {sub.data.attempt}번째 시도
        </div>
      </div>
      <div class="sub-body">
        <PhotoView b64={sub.photo} alt={sub.data.title} />
        <div class="grow">
          <div class="row wrap">
            <StatusChip status={sub.status} /> <VerdictBadge ai={sub.data.ai} />
          </div>
          <AiDetails sub={sub} />
          {sub.data.managerComment && <div class="small">선생님: {sub.data.managerComment}</div>}
        </div>
      </div>
      {sub.status !== 'ai_rejected' && (decided ? <details><summary class="small muted">결정 바꾸기</summary><ReviewButtons sub={sub} /></details> : <ReviewButtons sub={sub} />)}
    </section>
  );
}

function QuizCard({ sub }: { sub: Submission }) {
  const q = sub.data.quiz;
  if (!q) return null;
  const pct = q.total ? Math.round((q.score / q.total) * 100) : 0;
  return (
    <section class="card sub-card">
      <div class="sub-head">
        <div>
          <b>{sub.data.title}</b> 복습 퀴즈
        </div>
        <div>
          <span class={`chip ${pct >= 70 ? 'ok' : pct >= 40 ? 'warn' : 'bad'}`}>
            {q.score}/{q.total} ({pct}점)
          </span>{' '}
          <span class="muted small">{timeLabel(sub.createdAt)}</span>
        </div>
      </div>
      <ol class="quiz-result">
        {q.questions.map((qq, i) => (
          <li key={qq.id} class={q.results[i]?.correct ? 'right' : 'wrong'}>
            <div>{qq.q}</div>
            <div class="small">
              학생 답: <b>{q.answers[i] || '(빈칸)'}</b> <Icon name={q.results[i]?.correct ? 'check' : 'x'} size={16} class={q.results[i]?.correct ? 'ok' : 'bad'} /> · 정답: {qq.answer}
            </div>
            {q.results[i]?.feedback && <div class="muted small">{q.results[i].feedback}</div>}
          </li>
        ))}
      </ol>
    </section>
  );
}

function ScheduleSubmission({ sub }: { sub: Submission }) {
  const { db, toast, go } = useApp();
  const sch = sub.data.schedule;
  const [busy, setBusy] = useState(false);
  if (!sch) return null;
  async function apply() {
    setBusy(true);
    try {
      const s: Schedule = {
        date: sch!.targetDate,
        items: sch!.items,
        note: '',
        source: 'student',
        paperSubmissionId: sub.id,
        updatedAt: Date.now(),
      };
      await db.saveSchedule(s);
      await db.markScheduleSubmissionApplied(sub);
      toast('일과표를 적용했어요');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section class="card sub-card">
      <div class="sub-head">
        <div>
          <b>학생이 올린 일과표</b> → {dateLabel(sch.targetDate)}
        </div>
        <div class="muted small">{timeLabel(sub.createdAt)}</div>
      </div>
      <div class="sub-body">
        <PhotoView b64={sub.photo} alt="종이 일과표" />
        <ul class="grow sched-list">
          {sch.items.map((it) => (
            <li key={it.id}>
              {it.start}~{it.end} <b>{it.title}</b> <span class="muted small">{KIND_LABEL[it.kind]}{it.requirePhoto ? ' · 사진 인증' : ''}</span>
            </li>
          ))}
        </ul>
      </div>
      <div class="row">
        {sch.applied ? (
          <span class="chip ok">적용됨</span>
        ) : (
          <button class="btn primary" disabled={busy} onClick={apply}>
            이 일과표 적용
          </button>
        )}
        <button class="btn ghost" onClick={() => go('schedule', { date: sch.targetDate })}>
          일과표 편집으로
        </button>
      </div>
    </section>
  );
}
