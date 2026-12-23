// 저장하지 않은 내용이 있는 동안 등록해 두면, 다른 화면으로 가거나 창을 닫기 전에 물어보고 자동 새로고침도 미룬다
import { useEffect } from 'preact/hooks';

const dirty = new Set<symbol>();

export const hasUnsaved = () => dirty.size > 0;
export const leaveOk = () => !hasUnsaved() || confirm('저장하지 않은 내용이 있어요. 버리고 나갈까요?');

export function useUnsaved(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const k = Symbol();
    dirty.add(k);
    return () => void dirty.delete(k);
  }, [on]);
}

window.addEventListener('beforeunload', (e) => hasUnsaved() && e.preventDefault());
