/** 형 아이패드의 ntfy 앱으로 푸시 알림 (태블릿 core/Ntfy.kt 와 같은 모양). 실패해도 조용히 넘어간다 */
export interface NtfyTarget {
  ntfyServer: string;
  ntfyTopic: string;
  managerUrl: string;
}

export async function ntfySend(t: NtfyTarget, title: string, message: string, priority = 3, tags: string[] = []): Promise<void> {
  if (!t.ntfyTopic.trim()) return;
  const base = (t.ntfyServer.trim() || 'https://ntfy.sh').replace(/\/+$/, '');
  try {
    await fetch(base, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic: t.ntfyTopic.trim(), title, message, priority, tags, ...(t.managerUrl ? { click: t.managerUrl } : {}) }),
    });
  } catch {
    /* 알림은 놓쳐도 기록(Firestore)은 남아 있다 */
  }
}
