// 학생 웹이 선생님에게 알릴 일을 notify 문서로 쓴다 (태블릿 Remote.push, PC pushLocked 와 같다). 보내기는 firebase/functions/push.js
let sink: ((title: string, message: string, priority: number) => Promise<void>) | null = null;
export function setPushSink(f: typeof sink) {
  sink = f;
}

/** 선생님이 알림을 켰을 때만 보낸다. 실패해도 기록(Firestore)은 남아 있어서 조용히 넘어간다 */
export function pushSend(s: { pushOn?: boolean }, title: string, message: string, priority = 3) {
  if (s.pushOn && sink) void sink(title, message, priority).catch(() => {});
}
