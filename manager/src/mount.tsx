import { render, type ComponentChildren } from 'preact';
import { useErrorBoundary } from 'preact/hooks';

/** 화면을 그리다 오류가 나면, 눌러도 꿈쩍 않는 화면 대신 까닭과 다시 열 단추를 보여 준다 */
function Safe({ children }: { children: ComponentChildren }) {
  const [err] = useErrorBoundary((e) => console.error(e));
  if (!err) return <>{children}</>;
  return (
    <main class="center-page">
      <div class="card" role="alert">
        <h2>화면에 문제가 생겼어요</h2>
        <p>저장한 기록은 그대로 있어요. 다시 열어 주세요.</p>
        <p class="muted">또 그러면 이 글을 함께 알려 주세요: {String(err?.message || err).slice(0, 200)}</p>
        {/* 문제가 난 탭(#…)으로 바로 돌아가지 않게 첫 화면을 연다 */}
        <button class="btn primary" onClick={() => location.replace(location.pathname)}>다시 열기</button>
      </div>
    </main>
  );
}

export const mount = (app: ComponentChildren) => render(<Safe>{app}</Safe>, document.getElementById('app')!);
