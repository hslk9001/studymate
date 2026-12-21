/** 선생님 아이패드의 ntfy 앱으로 푸시 알림 (태블릿 core/Ntfy.kt 와 같은 모양). 실패해도 조용히 넘어간다 */
export interface NtfyTarget {
  ntfyServer: string;
  ntfyTopic: string;
  managerUrl: string;
  /** 선생님이 자체 푸시를 켰으면 true */
  pushOn?: boolean;
}

// 종단간 암호화를 켠 공간은 ntfy 서버가 내용을 못 보게 일반 문구만 보낸다 (태블릿·PC 도 같다)
let generic = false;
export function setNtfyGeneric(v: boolean) {
  generic = v;
}

// 자체 푸시: 학생 웹이 연결되면 db.notify 를 넣어 둔다. 선생님이 켰으면 ntfy 주제가 없어도 보낸다
let pushSink: ((title: string, message: string, priority: number) => Promise<void>) | null = null;
export function setPushSink(f: typeof pushSink) {
  pushSink = f;
}

export async function ntfySend(t: NtfyTarget, title: string, message: string, priority = 3, tags: string[] = []): Promise<void> {
  if (t.pushOn && pushSink) void pushSink(title, message, priority).catch(() => {});
  if (!t.ntfyTopic.trim()) return;
  if (generic) [title, message, tags] = ['스터디메이트', '새 알림이 있어요. 앱에서 확인해 주세요.', []];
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
