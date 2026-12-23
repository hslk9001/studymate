import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import type { AiVerdict, Submission, SubmissionStatus } from './types';
import { addDays, dateKey, dateLabel, jpegSrc } from './util';
import { Icon } from './icons';

export function Modal({ onClose, children, wide }: { onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div class="modal-bg" onClick={onClose}>
      <div ref={box} class={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" tabIndex={-1} onClick={(e) => e.stopPropagation()}>
        <button type="button" class="modal-x" onClick={onClose} aria-label="닫기">
          <Icon name="x" size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

/** 창이 떠 있는 동안: Esc 로 닫기, 초점을 창 안에 두고 닫으면 누르던 버튼으로 되돌리기, 뒤 화면이 같이 움직이지 않게 하기 */
function useDialog(box: { current: HTMLElement | null }, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const scroll = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (!box.current?.contains(before)) box.current?.focus();
    // 화면 읽어 주는 기능이 무슨 창인지 말하게
    const title = box.current?.querySelector('h2, h3')?.textContent;
    if (title && !box.current!.hasAttribute('aria-label')) box.current!.setAttribute('aria-label', title);
    const h = (e: KeyboardEvent) => {
      const all = [...document.querySelectorAll('[aria-modal]')];
      if (all[all.length - 1] !== box.current) return; // 겹쳐 뜨면 맨 위 창만
      if (e.key === 'Escape') return close.current();
      if (e.key !== 'Tab') return;
      const f = [...box.current!.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary')].filter((x) => !x.hasAttribute('disabled') && x.offsetParent);
      const edge = e.shiftKey ? f[0] : f[f.length - 1];
      if (document.activeElement !== edge && box.current!.contains(document.activeElement)) return;
      e.preventDefault();
      (e.shiftKey ? f[f.length - 1] : f[0])?.focus();
    };
    window.addEventListener('keydown', h);
    return () => {
      window.removeEventListener('keydown', h);
      document.body.style.overflow = scroll;
      before?.focus?.();
    };
  }, []);
}

export function PhotoView({ b64, alt }: { b64: string; alt: string }) {
  const [open, setOpen] = useState(false);
  if (!b64) return <div class="photo-empty">사진 없음 · 하루 지나면 지워져요</div>;
  return (
    <>
      <button type="button" class="thumb" onClick={() => setOpen(true)} aria-label={`${alt} 크게 보기`}>
        <img src={jpegSrc(b64)} alt={alt} />
      </button>
      {open && <PhotoFull b64={b64} alt={alt} onClose={() => setOpen(false)} />}
    </>
  );
}

function PhotoFull({ b64, alt, onClose }: { b64: string; alt: string; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  useDialog(box, onClose);
  return (
    <div ref={box} class="photo-full" role="dialog" aria-modal="true" aria-label={alt} tabIndex={-1} onClick={onClose}>
      <img src={jpegSrc(b64)} alt={alt} />
      <button type="button" class="modal-x" aria-label="닫기">
        <Icon name="x" size={18} />
      </button>
    </div>
  );
}

/** 화면 아래 알림. 인터넷이 끊긴 동안에는 그것도 계속 보여 준다 (질문·기록은 연결되면 올라가고, 목록·설정·일과표는 연결된 뒤 다시 눌러야 한다) */
export function Toasts({ list }: { list: { id: number; msg: string; err: boolean }[] }) {
  const [off, setOff] = useState(!navigator.onLine);
  const [slow, setSlow] = useState(0); // 오래 안 끝나는 저장의 수 (util.ts saving)
  useEffect(() => {
    const h = () => setOff(!navigator.onLine);
    window.addEventListener('online', h);
    window.addEventListener('offline', h);
    const s = (e: Event) => setSlow((n) => n + (e as CustomEvent<number>).detail);
    window.addEventListener('studymate-slow', s);
    return () => {
      window.removeEventListener('studymate-slow', s);
      window.removeEventListener('online', h);
      window.removeEventListener('offline', h);
    };
  }, []);
  return (
    <div class="toasts" role="status">
      {list.map((t) => (
        <div key={t.id} class={`toast ${t.err ? 'err' : ''}`}>
          {t.msg}
        </div>
      ))}
      {(off || slow > 0) && <div class="toast">{off ? '인터넷이 끊겼어요. 연결될 때까지 저장되지 않으니' : '인터넷이 느려요. 아직 저장하는 중이니'} 앱을 닫지 마세요.</div>}
    </div>
  );
}

/** 화면 전체 불러오기. 오래 걸리면 왜 그런지 알려 준다 */
export function Loading({ text = '불러오는 중…' }: { text?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 8000);
    return () => clearTimeout(t);
  }, []);
  return (
    <main class="center-page">
      <div class="loading" role="status">
        <Spinner />
        <p class="muted">{text}</p>
        {slow && (
          <>
            <p class="muted small">오래 걸리고 있어요. 인터넷 연결을 확인해 주세요.</p>
            <button class="btn small" onClick={() => location.reload()}>
              다시 시도
            </button>
          </>
        )}
      </div>
    </main>
  );
}

const VERDICT: Record<AiVerdict['verdict'], [string, string]> = {
  pass: ['AI 통과', 'ok'],
  suspicious: ['AI 의심', 'warn'],
  retake: ['AI 반려', 'bad'],
};

export function VerdictBadge({ ai }: { ai?: AiVerdict }) {
  if (!ai) return null;
  const [label, cls] = VERDICT[ai.verdict] ?? ['AI', ''];
  return (
    <span class={`chip ${cls}`}>
      {label} · {ai.score}점
    </span>
  );
}

const STATUS: Record<SubmissionStatus, [string, string]> = {
  ai_rejected: ['재촬영 요청됨', 'bad soft'],
  submitted: ['제출됨', 'ok'],
  flagged: ['확인 권장', 'warn'],
  escalated: ['선생님 확인 필요', 'bad'],
  approved: ['승인', 'ok'],
  rejected: ['반려', 'bad'],
  exempt: ['면제', ''],
};

export function StatusChip({ status }: { status: SubmissionStatus }) {
  const [label, cls] = STATUS[status] ?? [status, ''];
  return <span class={`chip ${cls}`}>{label}</span>;
}

const ITEM_STATE: Record<string, [string, string]> = {
  upcoming: ['예정', ''],
  active: ['진행 중', 'info'],
  awaiting: ['인증 대기', 'warn'],
  quiz: ['퀴즈 푸는 중', 'info'],
  done: ['완료', 'ok'],
  escalated: ['선생님 확인 필요', 'bad'],
  missed: ['미인증 · 잠금', 'bad'],
  rejected: ['반려 · 재인증', 'bad'],
  exempt: ['면제', ''],
  free: ['인증 없음', ''],
};

export function ItemStateChip({ state }: { state: string }) {
  const [label, cls] = ITEM_STATE[state] ?? [state, ''];
  return <span class={`chip ${cls}`}>{label}</span>;
}

export function DateNav({ date, onChange }: { date: string; onChange: (d: string) => void }) {
  return (
    <div class="datenav">
      <button class="btn ghost" onClick={() => onChange(addDays(date, -1))} aria-label="전날">
        <Icon name="chevL" size={18} />
      </button>
      <label class="datelabel">
        {dateLabel(date)}
        <input type="date" value={date} aria-label="날짜 고르기" onChange={(e) => onChange((e.target as HTMLInputElement).value || dateKey())} />
      </label>
      <button class="btn ghost" onClick={() => onChange(addDays(date, 1))} aria-label="다음 날">
        <Icon name="chevR" size={18} />
      </button>
      {date !== dateKey() && (
        <button class="btn ghost small" onClick={() => onChange(dateKey())}>
          오늘
        </button>
      )}
    </div>
  );
}

export function QrImage({ text, size = 240 }: { text: string; size?: number }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(text, { width: size, margin: 1, errorCorrectionLevel: 'M' }).then(setSrc, () => setSrc(''));
  }, [text, size]);
  return src ? <img class="qr" src={src} width={size} height={size} alt="QR 코드" /> : null;
}

export function AiDetails({ sub }: { sub: Submission }) {
  const ai = sub.data.ai;
  if (!ai) return null;
  // AI가 요약과 같은 말을 이유로 또 적으면 두 번 보이지 않게 뺀다
  const reasons = ai.reasons.filter((r) => r.trim() && r.trim() !== ai.summary.trim());
  return (
    <div class="ai-box">
      <div class="ai-summary">
        <span class="ai-tag">AI</span> {ai.summary}
      </div>
      {reasons.length > 0 && (
        <ul class="ai-reasons">
          {reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {ai.managerNote && <div class="ai-note">확인 포인트: {ai.managerNote}</div>}
      {ai.studentFeedback && <div class="muted small">학생에게 보낸 말: {ai.studentFeedback}</div>}
      {sub.data.duplicate && (
        <div class="alert warn small">예전에 낸 사진과 거의 같아요 (재사용 의심)</div>
      )}
    </div>
  );
}

export function Spinner() {
  return <span class="spinner" aria-label="처리 중" />;
}
