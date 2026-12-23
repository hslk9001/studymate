import { useEffect, useState } from 'preact/hooks';
import { useApp } from '../state';
import type { Question } from '../types';
import { aiConfig, draftAnswer } from '../ai';
import { agoLabel, josa } from '../util';
import { PhotoView } from '../components';
import { useUnsaved } from '../unsaved';

const STATUS_LABEL: Record<Question['status'], [string, string]> = {
  open: ['답 기다림', 'warn'],
  answered: ['답함', 'ok'],
  closed: ['끝남', ''],
};

export function Qna() {
  const { questions, person, settings, db, toast, go } = useApp();
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const list = filter === 'open' ? questions.filter((q) => q.status === 'open') : questions;
  const openCount = questions.filter((q) => q.status === 'open').length;

  return (
    <div class="page">
      <h2 class="page-title">{person.name}의 질문</h2>
      <div class="row wrap">
        <div class="seg">
          <button class={filter === 'open' ? 'on' : ''} onClick={() => setFilter('open')}>
            답 기다림 {openCount > 0 && `(${openCount})`}
          </button>
          <button class={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
            전체
          </button>
        </div>
        <label class="toggle">
          <input
            type="checkbox"
            checked={settings.qnaAutoAi}
            onChange={async (e) => {
              try {
                await db.saveSettings({ ...settings, qnaAutoAi: (e.target as HTMLInputElement).checked });
                toast('저장했어요');
              } catch (err) {
                toast((err as Error).message, 'err');
              }
            }}
          />
          질문이 오면 항상 AI가 먼저 바로 답하기
        </label>
        {!settings.qnaAutoAi && settings.qnaAutoNight !== false && (
          <p class="muted small">
            지금은 꺼 둬도 밤 {settings.qnaNightStart ?? 22}시 ~ 아침 {settings.qnaNightEnd ?? 8}시에는 AI가 먼저 답해요.{' '}
            <button class="link" onClick={() => go('settings', { section: 'rules' })}>
              바꾸기
            </button>
          </p>
        )}
      </div>
      {list.length === 0 && (
        <div class="card muted">
          {filter === 'open' ? '답할 질문이 없어요.' : '아직 질문이 없어요.'} 학생 앱의 「질문하기」로 글이나 사진으로 물어볼 수 있어요.
        </div>
      )}
      {list.map((q) => (
        <QuestionCard key={q.id} q={q} />
      ))}
    </div>
  );
}

function QuestionCard({ q }: { q: Question }) {
  const { db, global, hubSecrets, toast, person, settings } = useApp();
  const [photo, setPhoto] = useState<string | null>(null); // null = 불러오는 중, '' = 없음(하루 지나 지움)
  const [photoErr, setPhotoErr] = useState(false);
  const [text, setText] = useState('');
  const [draft, setDraft] = useState('');
  const [drafting, setDrafting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [label, cls] = STATUS_LABEL[q.status];

  useUnsaved(!!text.trim());

  const loadPhoto = () => {
    setPhotoErr(false);
    db.readQuestionPhoto(q.id).then(setPhoto, () => setPhotoErr(true));
  };
  useEffect(() => {
    if (q.hasPhoto) loadPhoto();
  }, [db, q.id, q.hasPhoto]);

  async function act(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section class={`card question ${q.status}`}>
      <div class="card-head">
        <div>
          <span class={`chip ${cls}`}>{label}</span> {q.subject && <span class="chip">{q.subject}</span>} <span class="muted small">{agoLabel(q.createdAt)}</span>
        </div>
      </div>
      <div class="q-body">
        {photo && <PhotoView b64={photo} alt="질문 사진" />}
        {q.hasPhoto && photo === null && !photoErr && <div class="photo-empty">사진 불러오는 중…</div>}
        {photoErr && (
          <button class="photo-empty" onClick={loadPhoto}>
            사진을 못 불러왔어요. 다시 불러오기
          </button>
        )}
        {q.hasPhoto && photo === '' && <div class="photo-empty">사진은 하루 지나 지웠어요</div>}
        <p class="q-text">{q.text || <span class="muted">(사진만 보냈어요)</span>}</p>
      </div>
      {q.answers.length > 0 && (
        <ul class="answers">
          {q.answers.map((a, i) => (
            <li key={i} class={a.by}>
              <span class="muted small">
                {a.by === 'ai' ? <span class="ai-tag">AI</span> : <b>{global.managerName}</b>} · {agoLabel(a.at)}
              </span>
              <div class="a-text">{a.text}</div>
            </li>
          ))}
        </ul>
      )}
      {q.studentSeenAt > 0 && q.answers.length > 0 && <div class="muted small">{josa(person.name, '이', '가')} {agoLabel(q.studentSeenAt)} 답을 봤어요</div>}

      {q.status !== 'closed' && (
        <div class="form">
          <textarea rows={4} placeholder="답을 적어 주세요" aria-label="답" value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
          <div class="row wrap">
            <button
              class="btn ghost"
              disabled={busy}
              onClick={() =>
                (!text.trim() || confirm('적던 답을 AI 초안으로 바꿀까요?')) &&
                act(async () => {
                  setDrafting(true);
                  const a = await draftAnswer(aiConfig(global, hubSecrets, 'qna'), { question: q.text, subject: q.subject, photo: photo || undefined, guide: settings });
                  setText(a);
                  setDraft(a);
                }).finally(() => setDrafting(false))
              }
            >
              {drafting ? 'AI가 쓰는 중…' : 'AI 초안'}
            </button>
            <button
              class="btn primary"
              disabled={busy || !text.trim()}
              onClick={() =>
                act(async () => {
                  await db.answerQuestion(q.id, { text: text.trim(), at: Date.now(), by: draft && draft.trim() === text.trim() ? 'ai' : 'manager' });
                  setText('');
                  setDraft('');
                  toast('답을 보냈어요');
                })
              }
            >
              답 보내기
            </button>
            <button class="btn ghost small" disabled={busy} onClick={() => act(() => db.updateQuestion(q.id, () => ({ status: 'closed' })))}>
              끝내기
            </button>
          </div>
        </div>
      )}
      <div class="row q-foot">
        {q.status === 'closed' && (
          <button class="btn ghost small" disabled={busy} onClick={() => act(() => db.updateQuestion(q.id, (x) => ({ status: x.answers.length ? 'answered' : 'open' })))}>
            다시 열기
          </button>
        )}
        <button
          class="btn ghost small danger-text"
          disabled={busy}
          onClick={() => {
            if (confirm('이 질문을 지울까요?')) void act(() => db.deleteQuestion(q.id));
          }}
        >
          지우기
        </button>
      </div>
    </section>
  );
}
