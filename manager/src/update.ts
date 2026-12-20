/**
 * 웹앱 자동 업데이트. 빌드할 때마다 version.json 의 build 값이 바뀐다.
 * - 앱으로 다시 돌아왔을 때(화면이 다시 보일 때) 새 버전이면 바로 새로고침
 * - 켜 둔 채로 새 버전이 나오면 화면 아래에 「새로고침」 띠를 띄운다
 */
declare const __BUILD_ID__: string;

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
  b.setAttribute('role', 'status');
  b.style.cssText =
    'position:fixed;left:50%;bottom:calc(76px + env(safe-area-inset-bottom));transform:translateX(-50%);z-index:9999;' +
    'background:#1f2937;color:#fff;padding:10px 14px;border-radius:12px;font-size:15px;display:flex;gap:10px;align-items:center;box-shadow:0 4px 16px rgba(0,0,0,.25)';
  b.textContent = '새 버전이 나왔어요.';
  const btn = document.createElement('button');
  btn.textContent = '새로고침';
  btn.style.cssText = 'background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:6px 12px;font-size:15px;font-weight:700';
  btn.onclick = () => location.reload();
  b.appendChild(btn);
  document.body.appendChild(b);
}

/** url: 이 페이지 기준 version.json 주소 (예: './version.json', '../version.json') */
export function watchForUpdates(url = './version.json') {
  if (location.protocol !== 'https:' || typeof __BUILD_ID__ === 'undefined' || __BUILD_ID__ === 'dev') return;
  let found = false;
  let lastCheck = 0;
  const check = async (reloadNow: boolean) => {
    lastCheck = Date.now();
    const b = await latestBuild(url);
    if (!b || b === __BUILD_ID__) return;
    found = true;
    if (reloadNow) location.reload();
    else banner();
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (found) location.reload();
    else if (Date.now() - lastCheck > 60_000) void check(true);
  });
  setInterval(() => void check(false), CHECK_EVERY);
  setTimeout(() => void check(false), 15_000);
}
