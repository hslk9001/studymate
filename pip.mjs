import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
const [name, lang] = process.argv.slice(2);
const exe = { chrome: 'C:/Program Files/Google/Chrome/Application/chrome.exe', msedge: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' }[name];
const port = name === 'chrome' ? 9333 : 9334;
fs.writeFileSync(`${process.env.RUNNER_TEMP}/v.html`, `<title>재밌는 영상 - YouTube</title><canvas id=c width=320 height=180></canvas><video id=v muted autoplay></video><script>
const x=c.getContext('2d');setInterval(()=>{x.fillStyle='hsl('+Date.now()/20%360+' 80% 50%)';x.fillRect(0,0,320,180)},50);v.srcObject=c.captureStream(20);v.play()</script>`);
spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${process.env.RUNNER_TEMP}/${name}`, `--lang=${lang}`, '--no-first-run', '--no-default-browser-check', `file:///${process.env.RUNNER_TEMP.replaceAll('\\', '/')}/v.html`], { env: { ...process.env, LANG: lang }, stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let page;
for (let i = 0; i < 40 && !page; i++) { await sleep(500); try { page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.includes('v.html')); } catch {} }
console.log('page', page?.title);
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let id = 0;
const cmd = (method, params) => new Promise((r) => { const n = ++id; ws.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id === n) r(j.result ?? j.error); }); ws.send(JSON.stringify({ id: n, method, params })); });
const base = [`--user-data-dir=${process.env.RUNNER_TEMP}/${name}`, `--lang=${lang}`];
const url = `file:///${process.env.RUNNER_TEMP.replaceAll('\\', '/')}/v.html`;
spawn(exe, [...base, '--new-window', '--window-name=공부', url], { stdio: 'ignore' }); await sleep(3000);
spawn(exe, [...base, `--app=${url}`], { stdio: 'ignore' }); await sleep(3000);
spawn(exe, [...base, '--incognito', '--inprivate', url], { stdio: 'ignore' }); await sleep(3000);
await cmd('Runtime.evaluate', { expression: `window.open(location.href,'p','popup,width=400,height=300')&&1`, userGesture: true }); await sleep(3000);
spawn(exe, [...base, '--profile-directory=Profile 2', url], { stdio: 'ignore' }); await sleep(5000);
// 진짜 설치한 앱(PWA)
try {
  const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const b = new WebSocket(webSocketDebuggerUrl); await new Promise((r) => (b.onopen = r));
  const bc = (method, params) => new Promise((r) => { const n = ++id; b.addEventListener('message', (m) => { const j = JSON.parse(m.data); if (j.id === n) r(j.result ?? j.error); }); b.send(JSON.stringify({ id: n, method, params })); });
  const u = 'https://hslk9001.github.io/studymate/student/';
  console.log('page install', JSON.stringify(await Promise.race([bc('PWA.install', { manifestId: u, installUrlOrBundleUrl: u }), sleep(20000)])));
  console.log('page launch', JSON.stringify(await Promise.race([bc('PWA.launch', { manifestId: u }), sleep(10000)])));
  await sleep(5000);
} catch (e) { console.log('page pwa error', String(e)); }
console.log(execFileSync('./pip.test.exe', ['-test.run', 'TestZzList', '-test.v'], { encoding: 'utf8' }));
process.exit(0);
