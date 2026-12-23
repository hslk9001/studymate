import { hasUnsaved } from './unsaved';

/**
 * 웹앱 자동 업데이트. 빌드할 때마다 version.json 의 build 값이 바뀐다.
 * - 오래 떠났다가 돌아왔을 때 새 버전이면 바로 새로고침
 * - 켜 둔 채로 새 버전이 나오거나, 하던 일이 있으면 화면 아래에 「새로고침」 띠만 띄운다
 */

const AWAY = 10 * 60_000; // 카메라·갤러리·카톡에 잠깐 다녀온 것은 「떠난 것」이 아니다 (쓰던 사진·글이 날아간다)
const CHECK_EVERY = 30 * 60_000;

async function latestBuild(url: string): Promise<string | null> {
  try {
    const res = await fetch(`${url}?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) return null;
    const j = (await res.json()) as { build?: string };
    return typeof j.build === 'string' ? j.build : null;
  } catch {
    return null;
  }
}

function banner() {
  if (document.getElementById('update-banner')) return;
  const b = document.createElement('div');
  b.id = 'update-banner';
  b.className = 'toast';
  b.setAttribute('role', 'status');
  b.textContent = '새 버전이 나왔어요.';
  const btn = document.createElement('button');
  btn.textContent = '새로고침';
  btn.className = 'btn small';
  btn.onclick = () => location.reload();
  b.appendChild(btn);
  document.body.appendChild(b);
}

/** url: 이 페이지 기준 version.json 주소 (예: './version.json', '../version.json') */
export function watchForUpdates(url = './version.json') {
  if (location.protocol !== 'https:' || typeof __BUILD_ID__ === 'undefined' || __BUILD_ID__ === 'dev') return;
  let lastCheck = 0;
  let hiddenAt = 0;
  const check = async (back: boolean) => {
    lastCheck = Date.now();
    const b = await latestBuild(url);
    if (!b || b === __BUILD_ID__) return;
    if (back && !hasUnsaved() && !document.querySelector('[aria-modal]')) location.reload();
    else banner();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return void (hiddenAt = Date.now());
    const back = Date.now() - hiddenAt > AWAY;
    if (back || Date.now() - lastCheck > 60_000) void check(back);
  });
  setInterval(() => void check(false), CHECK_EVERY);
  setTimeout(() => void check(false), 15_000);
}
