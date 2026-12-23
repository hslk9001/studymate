import { useEffect, useRef, useState } from 'preact/hooks';
import { useApp } from '../state';
import { type Kind, type QuizQuestion, type Schedule, type ScheduleItem, KIND_LABEL, SUBJECTS, emptyQuiz, isFocusKind } from '../types';
import { addDays, clampInt, dateLabel, fileToJpegBase64, normalizeEnd, normalizeTime, randomId, sortItems, timeInput, toMinutes, josa } from '../util';
import { useUnsaved } from '../unsaved';
import { DateNav, Modal, Spinner } from '../components';
import { generateQuiz, parseSchedulePhoto, aiConfig, hasAiKey } from '../ai';
import { GROUP_LABEL, applySubjectDefaults, photoHint, quizByDefault, subjectGroup } from '../subjects';

function newItem(prev?: ScheduleItem): ScheduleItem {
  const start = prev?.end ?? '09:00';
  const endMin = Math.min(toMinutes(start) + 60, 23 * 60 + 59);
  const end = `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
  return {
    id: randomId(8),
    start,
    end,
    title: '',
    subject: '수학',
    detail: '',
    kind: 'study',
    requirePhoto: true,
    criteria: '',
    quiz: emptyQuiz(),
  };
}

/** 직접 넣은 문제에서 학생이 못 풀거나 늘 틀리게 되는 것 */
export function quizProblem(it: ScheduleItem): string {
  if (it.quiz.mode !== 'manual' || (it.kind !== 'quiz' && !it.requirePhoto)) return '';
  if (it.quiz.questions.length === 0) return '퀴즈 문제가 없어요 (자동 출제로 바꾸거나 문제를 넣어 주세요)';
  for (const [i, q] of it.quiz.questions.entries()) {
    if (!q.q.trim()) return `Q${i + 1}: 문제를 적어 주세요`;
    if (q.type === 'mc' && q.choices.filter((c) => c.trim()).length < 2) return `Q${i + 1}: 보기를 2개 이상 적어 주세요`;
    if (q.type === 'mc' && !(q.answer.trim() && q.choices.includes(q.answer))) return `Q${i + 1}: 보기 앞의 동그라미를 눌러 정답을 골라 주세요`;
    if (!q.answer.trim()) return `Q${i + 1}: 모범 답안을 적어 주세요`;
  }
  return '';
}

function validate(items: ScheduleItem[]): string[] {
  const errs: string[] = [];
  for (const it of items) {
    const s = toMinutes(it.start);
    const e = toMinutes(it.end);
    const name = it.title || '(제목 없음)';
    if (Number.isNaN(s) || Number.isNaN(e)) errs.push(`${name}: 시간이 올바르지 않아요`);
    else if (e <= s) errs.push(`${name}: 끝나는 시간이 시작보다 늦어야 해요 (밤 12시까지는 00:00)`);
    if (!it.title.trim()) errs.push(`${it.start} 항목: 제목을 적어 주세요`);
    const q = quizProblem(it);
    if (q) errs.push(`${name} 퀴즈 ${q}`);
  }
  return errs;
}

/** 시간이 겹치는 일정 이름 쌍 */
export function overlaps(items: ScheduleItem[]): [string, string][] {
  const list = sortItems(items.map((it) => ({ ...it, end: normalizeEnd(it.end) })));
  const out: [string, string][] = [];
  let last: ScheduleItem | undefined; // 지금까지 가장 늦게 끝나는 것
  for (const it of list) {
    if (last && toMinutes(it.start) < toMinutes(last.end)) out.push([last.title || last.start, it.title || it.start]);
    if (!last || toMinutes(it.end) > toMinutes(last.end)) last = it;
  }
  return out;
}

/** 날짜마다 새로 만든다 (app.tsx 의 key): 앞 날짜의 항목이 다른 날에 섞여 저장되지 않는다 */
export function ScheduleEditor({ date }: { date: string }) {
  const { db, settings, secrets, toast, go } = useApp();
  const [remote, setRemote] = useState<Schedule | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [items, setItems] = useState<ScheduleItem[]>([]);
  const [note, setNote] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState('');
  const [uncertain, setUncertain] = useState<string[]>([]);
  const [editing, setEditing] = useState<ScheduleItem | null>(null);
  const [repeatOpen, setRepeatOpen] = useState(false);
  const [copyFrom, setCopyFrom] = useState('');
  const [incoming, setIncoming] = useState<{ items: ScheduleItem[]; memo: string } | null>(null); // 넣기 전에 바꿀지 더할지 물어볼 항목
  const [removed, setRemoved] = useState<{ item: ScheduleItem; at: number } | null>(null);
  const base = useRef(0); // 지금 고치고 있는 내용의 원본이 저장된 시각
  const fileRef = useRef<HTMLInputElement>(null);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  useUnsaved(dirty);
  const latest = useRef({ items, note });
  latest.current = { items, note };

  function load(s: Schedule | null) {
    setItems(sortItems(s?.items ?? []));
    setNote(s?.note ?? '');
    base.current = s?.updatedAt ?? 0;
  }
  useEffect(
    () =>
      db.watchSchedule(date, (s) => {
        setRemote(s);
        if (!dirtyRef.current) load(s);
        setLoaded(true);
      }),
    [db, date],
  );
  const conflict = dirty && !busy && !!remote && remote.updatedAt !== base.current;
  const clash = overlaps(items);

  function change(next: ScheduleItem[]) {
    setItems(next);
    setDirty(true);
  }
  function patch(id: string, p: Partial<ScheduleItem>) {
    change(items.map((it) => (it.id === id ? { ...it, ...p } : it)));
  }

  /** 사진이나 다른 날에서 가져온 항목. 이미 있으면 바꿀지 더할지 물어본다 (읽는 동안 고쳤을 수 있어 지금 값을 본다) */
  function receive(list: ScheduleItem[], memo: string, msg: string) {
    if (latest.current.items.length > 0) return setIncoming({ items: list, memo });
    place(list, memo);
    toast(msg);
  }
  function place(list: ScheduleItem[], memo: string) {
    change(sortItems(list));
    if (!latest.current.note.trim()) setNote(memo);
    setIncoming(null);
  }

  async function onPhoto(file: File) {
    if (!hasAiKey(settings, secrets, 'schedule')) return toast('설정 → AI 에서 API 키를 먼저 넣어 주세요', 'err');
    setBusy('AI가 일과표를 읽는 중… (10~30초)');
    try {
      const b64 = await fileToJpegBase64(file);
      const res = await parseSchedulePhoto(aiConfig(settings, secrets, 'schedule'), {
        jpegBase64: b64,
        date,
        quizCount: settings.defaultQuizCount,
      });
      setUncertain(res.uncertain);
      receive(res.items, res.note, `${res.items.length}개 항목을 읽었어요. 확인하고 저장해 주세요.`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy('');
    }
  }

  function cleaned(): ScheduleItem[] | null {
    const sorted = sortItems(items.map((it) => ({ ...it, start: normalizeTime(it.start), end: normalizeEnd(it.end) })));
    const errs = validate(sorted);
    if (errs.length) {
      toast(errs[0], 'err');
      return null;
    }
    return sorted;
  }

  async function save() {
    const sorted = cleaned();
    if (!sorted) return;
    if (conflict && !confirm('고치는 사이에 다른 곳에서 이 일과표를 바꿨어요. 내가 고친 것으로 덮어쓸까요?')) return;
    setBusy('저장 중…');
    try {
      const s: Schedule = { date, items: sorted, note, source: 'manager', paperSubmissionId: remote?.paperSubmissionId ?? '', updatedAt: 0 };
      await db.saveSchedule(s);
      base.current = s.updatedAt;
      setDirty(false);
      setRemoved(null);
      setItems(sorted);
      toast('저장했어요. 학생 기기에 곧 반영돼요.');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy('');
    }
  }

  /** 지금 일과표를 고른 날들에도 넣는다 (이 날도 같이 저장) */
  async function applyTo(dates: string[], skipExisting: boolean): Promise<void> {
    const sorted = cleaned();
    if (!sorted) return;
    setBusy('여러 날에 넣는 중…');
    try {
      const had = new Map((await db.readSchedulesIn(dates)).map((s) => [s.date, s]));
      const targets = dates.filter((d) => !skipExisting || !had.get(d)?.items.length);
      const list: Schedule[] = [
        { date, items: sorted, note, source: 'manager', paperSubmissionId: remote?.paperSubmissionId ?? '', updatedAt: 0 },
        ...targets.map((d) => ({ date: d, items: sorted.map((it) => ({ ...it, id: randomId(8) })), note: had.get(d)?.note || note, source: 'manager' as const, paperSubmissionId: '', updatedAt: 0 })),
      ];
      await db.saveSchedules(list);
      base.current = list[0].updatedAt;
      setDirty(false);
      setItems(sorted);
      setRepeatOpen(false);
      const skipped = dates.length - targets.length;
      toast(`${targets.length}일에 넣었어요${skipped ? ` (일과표가 있던 ${skipped}일은 건너뜀)` : ''}`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy('');
    }
  }

  async function doCopy() {
    try {
      const s = await db.readSchedule(copyFrom);
      if (!s?.items.length) return toast('그 날짜에는 일과표가 없어요', 'err');
      receive(
        s.items.map((it) => ({ ...it, id: randomId(8) })),
        s.note,
        `${dateLabel(copyFrom)} 일과표를 가져왔어요. 저장을 눌러 주세요.`,
      );
    } catch (e) {
      toast((e as Error).message, 'err');
    }
  }

  return (
    <div class="page">
      <DateNav date={date} onChange={(d) => go('schedule', { date: d })} />

      {conflict && (
        <div class="alert warn">
          고치는 사이에 다른 곳에서 이 일과표를 바꿨어요.{' '}
          <button
            class="btn small"
            onClick={() => {
              load(remote);
              setDirty(false);
            }}
          >
            내 것은 버리고 새로 불러오기
          </button>
        </div>
      )}

      {remote?.source === 'student' && (
        <div class="alert">이 일과표는 {josa(settings.studentName, '이', '가')} 종이를 찍어 올린 거예요. 확인하고 고칠 게 있으면 고쳐서 저장하세요.</div>
      )}

      <section class="card">
        <div class="row wrap">
          <button class="btn primary" disabled={!!busy || !loaded} onClick={() => fileRef.current?.click()}>
            종이 일과표 사진으로 입력
          </button>
          <button class="btn" disabled={!loaded} onClick={() => change([...items, newItem(items[items.length - 1])])}>
            ＋ 항목 추가
          </button>
          <span class="spacer" />
          <input type="date" value={copyFrom} aria-label="복사해 올 날짜" onChange={(e) => setCopyFrom((e.target as HTMLInputElement).value)} />
          <button class="btn ghost" disabled={!copyFrom || !loaded} onClick={doCopy}>
            이 날짜에서 복사
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = (e.target as HTMLInputElement).files?.[0];
            (e.target as HTMLInputElement).value = '';
            if (f) onPhoto(f);
          }}
        />
        {busy && (
          <div class="alert">
            <Spinner /> {busy}
          </div>
        )}
        {uncertain.length > 0 && (
          <div class="alert warn">
            AI가 확실하지 않았던 부분:
            <ul>
              {uncertain.map((u) => (
                <li key={u}>{u}</li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section class="card">
        {!loaded ? (
          <div class="muted">불러오는 중…</div>
        ) : items.length === 0 ? (
          <div class="empty">이 날의 일과표가 비어 있어요. 사진으로 입력하거나 항목을 추가해 주세요.</div>
        ) : (
          <div class="items">
            {items.map((it) => (
              <div class={`item-row kind-${it.kind}`} key={it.id}>
                <div class="times">
                  <input type="time" value={it.start} aria-label="시작 시간" onChange={(e) => patch(it.id, { start: (e.target as HTMLInputElement).value })} />
                  <span>~</span>
                  <input type="time" value={timeInput(it.end)} aria-label="끝나는 시간" onChange={(e) => patch(it.id, { end: (e.target as HTMLInputElement).value })} />
                </div>
                <input
                  class="title-in"
                  placeholder="할 일 (예: 수학 쎈 B단계)"
                  aria-label="할 일"
                  value={it.title}
                  onInput={(e) => patch(it.id, { title: (e.target as HTMLInputElement).value })}
                />
                <select value={it.kind} aria-label="종류" onChange={(e) => {
                  const kind = (e.target as HTMLSelectElement).value as Kind;
                  const next = { ...it, kind, requirePhoto: kind === 'study', quiz: kind === 'quiz' ? { ...it.quiz, mode: it.quiz.mode === 'none' ? 'auto' : it.quiz.mode } : it.quiz };
                  patch(it.id, kind === 'study' ? applySubjectDefaults(next, it.quiz.count) : next);
                }}>
                  {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
                    <option key={k} value={k}>
                      {KIND_LABEL[k]}
                    </option>
                  ))}
                </select>
                <span class="row-break" aria-hidden="true" />
                <span
                  class={`chip ${isFocusKind(it.kind) ? 'warn' : 'ok'}`}
                  title={isFocusKind(it.kind) ? '쉬는 시간 계열이 아니라서 유튜브·인스타·게임 같은 오락을 열면 경고 → 잠금' : '쉬는 시간이라 오락 앱을 막지 않아요'}
                >
                  {isFocusKind(it.kind) ? '오락 차단' : '자유'}
                </span>
                {it.kind !== 'quiz' && (
                  <label class="toggle">
                    <input
                      type="checkbox"
                      checked={it.requirePhoto}
                      onChange={(e) => patch(it.id, applySubjectDefaults({ ...it, requirePhoto: (e.target as HTMLInputElement).checked }, it.quiz.count))}
                    />
                    사진 인증
                  </label>
                )}
                <button class="btn ghost small" onClick={() => setEditing(it)}>
                  자세히{it.criteria ? ' ✎' : ''}
                  {it.quiz.mode !== 'none' ? ' · 퀴즈' : ''}
                </button>
                <button
                  class="btn ghost small danger-text"
                  aria-label={`${it.title || '항목'} 삭제`}
                  onClick={() => {
                    setRemoved({ item: it, at: items.indexOf(it) });
                    change(items.filter((x) => x.id !== it.id));
                  }}
                >
                  삭제
                </button>
                {it.detail && <div class="item-detail muted small">{it.subject} · {it.detail}</div>}
              </div>
            ))}
          </div>
        )}
        {removed && (
          <div class="undo-row" role="status">
            「{removed.item.title || '항목'}」 지웠어요
            <button
              class="btn ghost small"
              onClick={() => {
                change([...items.slice(0, removed.at), removed.item, ...items.slice(removed.at)]);
                setRemoved(null);
              }}
            >
              되돌리기
            </button>
          </div>
        )}
        {clash.length > 0 && (
          <div class="alert warn small">시간이 겹쳐요: {clash.map(([a, b]) => `「${a}」 ↔ 「${b}」`).join(', ')}</div>
        )}
        <label class="block stack">
          <span>
            메모 <span class="muted small">· 학생 첫 화면 맨 위에 「메모」로 보여요</span>
          </span>
          <input value={note} placeholder="예: 오늘은 수학 오답 꼭 다시 보기!"  onInput={(e) => { setNote((e.target as HTMLInputElement).value); setDirty(true); }} />
        </label>
      </section>

      <div class="savebar">
        <button class="btn ghost" disabled={!!busy || items.length === 0} onClick={() => setRepeatOpen(true)}>
          다른 날에도 넣기
        </button>
        <button class="btn primary" disabled={!!busy || !dirty} onClick={save}>
          {dirty ? '저장' : '저장됨'}
        </button>
      </div>

      {incoming && (
        <Modal onClose={() => setIncoming(null)}>
          <h3>가져온 일정 {incoming.items.length}개</h3>
          <p>
            이 날에는 이미 일정이 {items.length}개 있어요. 새로 바꿀까요, 있던 일정에 더할까요?
          </p>
          <ul class="sched-list">
            {incoming.items.map((it) => (
              <li key={it.id}>
                {it.start}~{it.end} <b>{it.title}</b>
              </li>
            ))}
          </ul>
          <div class="row wrap">
            <button class="btn primary" onClick={() => place(incoming.items, incoming.memo)}>
              이걸로 바꾸기
            </button>
            <button class="btn" onClick={() => place([...items, ...incoming.items], incoming.memo)}>
              있던 일정에 더하기
            </button>
            <button class="btn ghost" onClick={() => setIncoming(null)}>
              취소
            </button>
          </div>
        </Modal>
      )}

      {repeatOpen && <RepeatModal date={date} busy={!!busy} onClose={() => setRepeatOpen(false)} onApply={applyTo} />}

      {editing && (
        <ItemModal
          item={editing}
          dayItems={items}
          onClose={() => setEditing(null)}
          onSave={(it) => {
            patch(it.id, it);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

const DOW_LABEL = ['일', '월', '화', '수', '목', '금', '토'];
const dowOf = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getDay();
};

/** 요일 반복: 고른 요일마다 몇 주 동안 같은 일과표를 넣는다 */
function RepeatModal({
  date,
  busy,
  onClose,
  onApply,
}: {
  date: string;
  busy: boolean;
  onClose: () => void;
  onApply: (dates: string[], skipExisting: boolean) => Promise<void>;
}) {
  const [days, setDays] = useState<Set<number>>(() => new Set([dowOf(date)]));
  const [weeks, setWeeks] = useState(4);
  const [skip, setSkip] = useState(true);
  const toggle = (d: number) => {
    const next = new Set(days);
    if (next.has(d)) next.delete(d);
    else next.add(d);
    setDays(next);
  };
  const preset = (list: number[]) => setDays(new Set(list));
  const targets = Array.from({ length: weeks * 7 }, (_, i) => addDays(date, i + 1)).filter((d) => days.has(dowOf(d)));
  const md = (k: string) => `${Number(k.slice(5, 7))}/${Number(k.slice(8, 10))}`;
  return (
    <Modal onClose={onClose}>
      <h3>다른 날에도 넣기</h3>
      <p class="muted small">지금 일과표({md(date)} {DOW_LABEL[dowOf(date)]})를 고른 요일마다 넣어요. 학교 가는 날처럼 매주 같은 일정에 좋아요.</p>
      <div class="label">요일</div>
      <div class="dow-pick">
        {[1, 2, 3, 4, 5, 6, 0].map((d) => (
          <button key={d} type="button" class={`dow ${days.has(d) ? 'on' : ''} ${d === 0 ? 'sun' : d === 6 ? 'sat' : ''}`} onClick={() => toggle(d)}>
            {DOW_LABEL[d]}
          </button>
        ))}
      </div>
      <div class="row wrap" style={{ margin: '8px 0 14px' }}>
        <button type="button" class="btn ghost small" onClick={() => preset([1, 2, 3, 4, 5])}>
          평일
        </button>
        <button type="button" class="btn ghost small" onClick={() => preset([0, 6])}>
          주말
        </button>
        <button type="button" class="btn ghost small" onClick={() => preset([0, 1, 2, 3, 4, 5, 6])}>
          매일
        </button>
      </div>
      <label class="block">
        기간
        <select value={weeks} onChange={(e) => setWeeks(Number((e.target as HTMLSelectElement).value))}>
          {[1, 2, 3, 4, 6, 8].map((w) => (
            <option key={w} value={w}>
              앞으로 {w}주
            </option>
          ))}
        </select>
      </label>
      <label class="toggle">
        <input type="checkbox" checked={skip} onChange={(e) => setSkip((e.target as HTMLInputElement).checked)} />
        이미 일과표가 있는 날은 건너뛰기
      </label>
      <p class="small muted">
        {targets.length === 0 ? '요일을 골라 주세요.' : `${targets.length}일: ${targets.slice(0, 10).map((d) => `${md(d)}(${DOW_LABEL[dowOf(d)]})`).join(', ')}${targets.length > 10 ? ' …' : ''}`}
      </p>
      <div class="row">
        <button class="btn primary" disabled={busy || targets.length === 0} onClick={() => onApply(targets, skip)}>
          {busy ? '넣는 중…' : `${targets.length}일에 넣기`}
        </button>
        <button class="btn ghost" onClick={onClose}>
          취소
        </button>
      </div>
    </Modal>
  );
}

function ItemModal({
  item,
  dayItems,
  onClose,
  onSave,
}: {
  item: ScheduleItem;
  dayItems: ScheduleItem[];
  onClose: () => void;
  onSave: (it: ScheduleItem) => void;
}) {
  const { settings, secrets, toast } = useApp();
  const [it, setIt] = useState<ScheduleItem>(item);
  const [busy, setBusy] = useState(false);
  const changed = it !== item;
  useUnsaved(changed);
  const close = () => (!changed || confirm('고친 내용을 버릴까요?')) && onClose();
  const ok = () => {
    const quiz = {
      ...it.quiz,
      count: clampInt(it.quiz.count || NaN, 1, 10, settings.defaultQuizCount),
      questions: it.quiz.questions.map((q) => ({ ...q, choices: q.choices.filter((c) => c.trim()) })),
    };
    const why = quizProblem({ ...it, quiz });
    if (why) return toast(why, 'err');
    onSave({ ...it, quiz });
  };
  const set = (p: Partial<ScheduleItem>) => setIt({ ...it, ...p });
  const setQ = (qs: QuizQuestion[]) => setIt({ ...it, quiz: { ...it.quiz, questions: qs } });

  async function aiQuiz() {
    if (!hasAiKey(settings, secrets, 'quiz')) return toast('설정 → AI 에서 API 키를 먼저 넣어 주세요', 'err');
    setBusy(true);
    try {
      const target =
        it.kind === 'quiz'
          ? {
              ...it,
              title: it.title || '오늘 공부 종합 복습',
              detail:
                (it.detail ? it.detail + '\n' : '') +
                '오늘 공부한 것: ' +
                dayItems
                  .filter((x) => x.kind === 'study')
                  .map((x) => `${x.subject} ${x.title} ${x.detail}`)
                  .join(' / '),
            }
          : it;
      const qs = await generateQuiz(aiConfig(settings, secrets, 'quiz'), {
        item: target,
        count: it.quiz.count || settings.defaultQuizCount,
      });
      setIt((x) => ({ ...x, quiz: { ...x.quiz, mode: 'manual', questions: [...x.quiz.questions, ...qs] } }));
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal onClose={close} wide>
      <h3>
        {it.start}~{it.end} {it.title || '항목'}
      </h3>
      <div class="form">
        <div class="row">
          <label>
            과목
            <select value={it.subject} onChange={(e) => set(applySubjectDefaults({ ...it, subject: (e.target as HTMLSelectElement).value }, it.quiz.count))}>
              {[...new Set([...SUBJECTS, it.subject])].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label class="grow">
            범위 / 분량
            <input value={it.detail} placeholder="예: 쎈 p.30~45, 오답 정리" onInput={(e) => set({ detail: (e.target as HTMLInputElement).value })} />
          </label>
        </div>
        {it.kind === 'study' && (() => {
          const g = subjectGroup(it.subject, it.title);
          return (
            <p class="muted small">
              {GROUP_LABEL[g]} 기본 규칙: {photoHint(g)} {quizByDefault(g) ? '복습 퀴즈가 자동으로 나와요.' : '복습 퀴즈는 기본으로 없어요.'}
            </p>
          );
        })()}
        <label>
          인증 기준 <span class="muted small">(AI가 사진을 판단할 때 써요. 예: "풀이 과정이 보여야 함, 채점 표시 필수, 단어 30개")</span>
          <textarea rows={3} value={it.criteria} onInput={(e) => set({ criteria: (e.target as HTMLTextAreaElement).value })} />
        </label>

        <h4>복습 퀴즈</h4>
        <div class="row wrap">
          <select
            aria-label="복습 퀴즈 내는 방법"
            value={it.quiz.mode}
            onChange={(e) => set({ quiz: { ...it.quiz, mode: (e.target as HTMLSelectElement).value as ScheduleItem['quiz']['mode'] } })}
          >
            {it.kind !== 'quiz' && <option value="none">퀴즈 없음</option>}
            <option value="auto">{it.kind === 'quiz' ? '자동 출제 (오늘 인증 사진을 보고 AI가 출제)' : '자동 출제 (인증 사진을 보고 AI가 출제)'}</option>
            <option value="manual">직접 넣은 문제</option>
          </select>
          <label>
            문제 수
            <input
              type="number"
              min={1}
              max={10}
              inputMode="numeric"
              value={it.quiz.count || ''}
              onInput={(e) => set({ quiz: { ...it.quiz, count: Number((e.target as HTMLInputElement).value) } })}
            />
          </label>
        </div>
        {it.quiz.mode === 'manual' && (
          <div class="quiz-editor">
            {it.quiz.questions.map((q, qi) => (
              <div class="q-card" key={q.id}>
                <div class="row">
                  <b>Q{qi + 1}</b>
                  <select
                    aria-label={`${qi + 1}번 문제 종류`}
                    value={q.type}
                    onChange={(e) => {
                      const type = (e.target as HTMLSelectElement).value as QuizQuestion['type'];
                      setQ(it.quiz.questions.map((x) => (x.id === q.id ? { ...x, type, choices: type === 'mc' ? (x.choices.length ? x.choices : ['', '', '', '']) : [] } : x)));
                    }}
                  >
                    <option value="mc">객관식</option>
                    <option value="short">주관식</option>
                  </select>
                  <span class="spacer" />
                  <button class="btn ghost small danger-text" onClick={() => setQ(it.quiz.questions.filter((x) => x.id !== q.id))}>
                    삭제
                  </button>
                </div>
                <textarea
                  rows={2}
                  placeholder="문제"
                  value={q.q}
                  onInput={(e) => setQ(it.quiz.questions.map((x) => (x.id === q.id ? { ...x, q: (e.target as HTMLTextAreaElement).value } : x)))}
                />
                {q.type === 'mc' &&
                  q.choices.map((c, ci) => (
                    <div class="row" key={ci}>
                      <input
                        type="radio"
                        name={`ans-${q.id}`}
                        checked={q.answer === c && c !== ''}
                        disabled={!c.trim()}
                        aria-label={`보기 ${ci + 1}이 정답`}
                        onChange={() => setQ(it.quiz.questions.map((x) => (x.id === q.id ? { ...x, answer: c } : x)))}
                      />
                      <input
                        class="grow"
                        placeholder={`보기 ${ci + 1}`}
                        value={c}
                        onInput={(e) => {
                          const v = (e.target as HTMLInputElement).value;
                          setQ(
                            it.quiz.questions.map((x) =>
                              x.id === q.id
                                ? { ...x, choices: x.choices.map((cc, i) => (i === ci ? v : cc)), answer: x.answer === c ? v : x.answer }
                                : x,
                            ),
                          );
                        }}
                      />
                    </div>
                  ))}
                {q.type === 'short' && (
                  <input
                    placeholder="모범 답안"
                    value={q.answer}
                    onInput={(e) => setQ(it.quiz.questions.map((x) => (x.id === q.id ? { ...x, answer: (e.target as HTMLInputElement).value } : x)))}
                  />
                )}
                <input
                  placeholder="해설 (선택)"
                  value={q.explanation}
                  onInput={(e) => setQ(it.quiz.questions.map((x) => (x.id === q.id ? { ...x, explanation: (e.target as HTMLInputElement).value } : x)))}
                />
              </div>
            ))}
            <div class="row wrap">
              <button
                class="btn"
                onClick={() =>
                  setQ([...it.quiz.questions, { id: randomId(8), type: 'mc', q: '', choices: ['', '', '', ''], answer: '', explanation: '' }])
                }
              >
                ＋ 객관식
              </button>
              <button
                class="btn"
                onClick={() => setQ([...it.quiz.questions, { id: randomId(8), type: 'short', q: '', choices: [], answer: '', explanation: '' }])}
              >
                ＋ 주관식
              </button>
              <button class="btn primary" disabled={busy} onClick={aiQuiz}>
                {busy && <Spinner />} AI로 {it.quiz.count || 3}문제 만들기
              </button>
            </div>
          </div>
        )}
        {it.quiz.mode === 'auto' && (
          <p class="muted small">
            {it.kind === 'quiz'
              ? '이 시간이 되면 오늘 인증 사진들을 보고 AI가 문제를 내요.'
              : '인증 사진이 통과하면, 사진 속 내용을 보고 AI가 바로 문제를 내요. 퀴즈를 다 풀어야 이 일정이 끝나요.'}
          </p>
        )}
        <div class="row">
          <button class="btn primary" onClick={ok}>
            확인
          </button>
          <button class="btn ghost" onClick={close}>
            취소
          </button>
        </div>
      </div>
    </Modal>
  );
}
