// 화면 모양: 애플 기기(아이폰·아이패드·맥)는 리퀴드 글래스, 나머지는 기본(평평한) 모양.
// index.html·student/index.html 의 첫 스크립트가 같은 규칙으로 <html class="glass"> 를 먼저 붙여서 깜빡이지 않는다.
// 주소에 ?look=glass | flat | auto 를 붙여도 바꿀 수 있다 (이 기기에만 기억).
export type Look = 'auto' | 'glass' | 'flat';

const KEY = 'studymate.look';

/** 아이패드는 사파리가 맥처럼 알려 주기도 해서 Macintosh 도 애플 기기로 본다 */
export const isApple = () => /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent);

export function getLook(): Look {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'glass' || v === 'flat' ? v : 'auto';
  } catch {
    return 'auto';
  }
}

export function setLook(v: Look) {
  try {
    if (v === 'auto') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* 사생활 보호 모드 등: 이번에만 적용 */
  }
  const glass = v === 'auto' ? isApple() : v === 'glass';
  document.documentElement.classList.toggle('glass', glass);
  // 위 상태 막대 색 (밝은 화면, 어두운 화면 순서) — index.html 과 같은 값
  const [light, dark] = glass ? ['#f2f2f7', '#050507'] : ['#ffffff', '#0e0e11'];
  const metas = document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]');
  if (metas[0]) metas[0].content = light;
  if (metas[1]) metas[1].content = dark;
}

export const isGlass = () => document.documentElement.classList.contains('glass');
