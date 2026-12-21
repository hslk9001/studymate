import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import type { AiVerdict, Submission, SubmissionStatus } from './types';
import { addDays, dateKey, dateLabel, jpegSrc } from './util';
import { Icon } from './icons';

export function Modal({ onClose, children, wide }: { onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div class="modal-bg" onClick={onClose}>
      <div class={`modal ${wide ? 'wide' : ''}`} onClick={(e) => e.stopPropagation()}>
        <button class="modal-x" onClick={onClose} aria-label="닫기">
          <Icon name="x" size={18} />
        </button>
        {children}
      </div>
    </div>
  );
}

export function PhotoView({ b64, alt }: { b64: string; alt: string }) {
  const [open, setOpen] = useState(false);
  if (!b64) return <div class="photo-empty">사진 없음 · 하루 지나면 지워져요</div>;
  return (
    <>
      <img class="thumb" src={jpegSrc(b64)} alt={alt} onClick={() => setOpen(true)} />
      {open && (
        <div class="photo-full" onClick={() => setOpen(false)}>
          <img src={jpegSrc(b64)} alt={alt} />
        </div>
      )}
    </>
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
      <button class="btn ghost" onClick={() => onChange(addDays(date, -1))}>
        <Icon name="chevL" size={18} />
      </button>
      <label class="datelabel">
        {dateLabel(date)}
        <input type="date" value={date} onChange={(e) => onChange((e.target as HTMLInputElement).value || dateKey())} />
      </label>
      <button class="btn ghost" onClick={() => onChange(addDays(date, 1))}>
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
