import { useState } from 'preact/hooks';
import type { AiProvider, GlobalSettings, Secrets } from '../types';
import { DEFAULT_GEMINI_MODEL } from '../types';
import { cleanApiKey, geminiCheckUrl, listGeminiModels, testKey } from '../ai';

export const CLAUDE_MODELS: [string, string][] = [
  ['claude-opus-5-5', 'Claude Opus 5.5 (가장 꼼꼼함)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠르고 저렴)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴)'],
];

const PROVIDERS: [AiProvider, string, string][] = [
  ['claude', 'Claude', '사진 판정이 꼼꼼해요. 쓴 만큼 돈이 나가요 (Console에서 월 한도를 걸어 두세요).'],
  ['gemini', '제미나이 (무료 가능)', 'Google AI Studio 키는 무료 한도 안에서 공짜예요. 무료 한도에서는 보낸 사진·글을 구글이 개선에 쓸 수 있어요.'],
];

/** AI 회사·모델·키 입력. 처음 설정과 「설정 → AI」에서 같이 쓴다 */
export function AiFields({
  g,
  set,
  sec,
  setSec,
  toast,
}: {
  g: Pick<GlobalSettings, 'provider' | 'model' | 'geminiModel'>;
  set: (p: Partial<GlobalSettings>) => void;
  sec: Secrets;
  setSec: (p: Partial<Secrets>) => void;
  toast: (m: string, k?: 'ok' | 'err') => void;
}) {
  const [busy, setBusy] = useState(false);
  const [geminiList, setGeminiList] = useState<string[]>([]);
  const isGemini = g.provider === 'gemini';
  const key = isGemini ? sec.geminiApiKey ?? '' : sec.claudeApiKey;

  async function test() {
    setBusy(true);
    try {
      const r = await testKey({ provider: g.provider, apiKey: key.trim(), model: isGemini ? g.geminiModel : g.model });
      toast(`✅ ${r}`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function loadGemini() {
    setBusy(true);
    try {
      const list = await listGeminiModels((sec.geminiApiKey ?? '').trim());
      setGeminiList(list);
      toast(list.length ? `모델 ${list.length}개를 찾았어요` : '쓸 수 있는 모델이 없어요', list.length ? 'ok' : 'err');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="ai-fields">
      <div class="choice-grid">
        {PROVIDERS.map(([v, label, help]) => (
          <button key={v} type="button" class={`choice ${g.provider === v ? 'on' : ''}`} onClick={() => set({ provider: v })}>
            <b>{label}</b>
            <span class="muted small">{help}</span>
          </button>
        ))}
      </div>

      {isGemini ? (
        <>
          <label>
            제미나이 API 키{' '}
            <span class="muted small">
              (<a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a> → 「API 키 만들기」, AQ. 또는 AIza 로 시작)
            </span>
            <input
              type="password"
              autoComplete="off"
              placeholder="AQ.… 또는 AIza…"
              value={sec.geminiApiKey ?? ''}
              onInput={(e) => setSec({ geminiApiKey: cleanApiKey((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label>
            모델
            <div class="row">
              {geminiList.length ? (
                <select value={g.geminiModel} onChange={(e) => set({ geminiModel: (e.target as HTMLSelectElement).value })}>
                  {!geminiList.includes(g.geminiModel) && <option value={g.geminiModel}>{g.geminiModel}</option>}
                  {geminiList.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <input value={g.geminiModel} placeholder={DEFAULT_GEMINI_MODEL} onInput={(e) => set({ geminiModel: (e.target as HTMLInputElement).value.trim() })} />
              )}
              <button type="button" class="btn ghost small" disabled={busy || !sec.geminiApiKey} onClick={loadGemini}>
                모델 목록
              </button>
            </div>
            <span class="muted small">이름에 flash 가 들어간 모델이 무료 한도가 넉넉해요. 모르면 그대로 두세요.</span>
          </label>
        </>
      ) : (
        <>
          <label>
            Claude API 키 <span class="muted small">(console.anthropic.com → API 키 → 키 만들기, sk-ant- 로 시작)</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="sk-ant-..."
              value={sec.claudeApiKey}
              onInput={(e) => setSec({ claudeApiKey: cleanApiKey((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label>
            모델
            <select value={g.model} onChange={(e) => set({ model: (e.target as HTMLSelectElement).value })}>
              {!CLAUDE_MODELS.some(([v]) => v === g.model) && <option value={g.model}>{g.model}</option>}
              {CLAUDE_MODELS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <div class="row wrap">
        <button type="button" class="btn" disabled={busy || !key.trim()} onClick={test}>
          {busy ? '확인 중…' : '연결 테스트'}
        </button>
        {isGemini && key.trim() && (
          <a class="btn ghost" href={geminiCheckUrl(key)} target="_blank" rel="noreferrer noopener">
            🔎 구글 답 직접 보기
          </a>
        )}
      </div>
      {isGemini && key.trim() && (
        <p class="muted small">
          「연결 테스트」가 안 되면 「🔎 구글 답 직접 보기」를 눌러요. 새 창에 gemini 모델 이름들이 보이면 키는 정상이고, <b>error</b> 가 보이면 키가 틀린 거예요 (message 와 reason 을 확인해요).
        </p>
      )}
      <p class="muted small">
        키는 형 공간과 각 학생 공간에 저장돼서 학생 기기도 같은 키로 사진을 판정해요. 키가 새어 나가도 피해가 없게 Claude는 Console의 「한도」에서 월 사용 한도를,
        제미나이는 무료 키(결제 정보 없는 프로젝트)를 쓰세요.
      </p>
    </div>
  );
}
