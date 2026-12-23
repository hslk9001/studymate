import { useState } from 'preact/hooks';
import type { AiFeature, AiProvider, AiRoute, GlobalSettings, Secrets, ServiceAi } from '../types';
import { AI_FEATURES, AI_PROVIDERS, DEFAULT_GEMINI_MODEL, PROVIDER_LABEL } from '../types';
import { cleanApiKey, defaultModelFor, geminiCheckUrl, keyFor, listGeminiModels, listOpenAiModels, routeFor, testKey } from '../ai';
import { estimateLabel } from '../prices';
import { Icon } from '../icons';

/** 회사별 현행 모델 (2026-12-22 공식 문서 기준). 값은 prices.ts 에 있어야 한다 */
export const CLAUDE_MODELS: [string, string][] = [
  ['claude-fable-5-2', 'Claude Fable 5.2 (가장 똑똑함·비쌈)'],
  ['claude-opus-5-6', 'Claude Opus 5.6 (아주 꼼꼼함, 기본)'],
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6 (빠르고 꼼꼼함)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴·빠름)'],
];
export const OPENAI_MODELS: [string, string][] = [
  ['gpt-6.3-astra', 'GPT-6.3 Astra (가장 똑똑함·비쌈)'],
  ['gpt-6.2-sol', 'GPT-6.2 Sol (꼼꼼함)'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra (중간·그림 읽기 좋음)'],
  ['gpt-6-luna', 'GPT-6 Luna (가장 저렴·빠름, 기본)'],
];
export const GEMINI_MODELS: [string, string][] = [
  ['gemini-4-carbon', 'Gemini 4 Carbon (가장 똑똑함·유료 키만)'],
  ['gemini-4-neon', 'Gemini 4 Neon (꼼꼼함·유료 키만)'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen (빠르고 꼼꼼함)'],
  ['gemini-helium', 'Gemini Helium (가장 새것·빠름, 기본)'],
  ['gemini-3.8-flash', 'Gemini 3.8 Flash (빠름)'],
  ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite (가장 저렴)'],
];
const MODELS: Record<AiProvider, [string, string][]> = { claude: CLAUDE_MODELS, openai: OPENAI_MODELS, gemini: GEMINI_MODELS };

/** 가성비 추천: [사진 판정, 나머지] */
const RECOMMENDED: Record<AiProvider, [string, string]> = {
  claude: ['claude-sonnet-5-6', 'claude-haiku-5-5'],
  openai: ['gpt-6.1-terra', 'gpt-6-luna'],
  gemini: ['gemini-helium', 'gemini-3.5-flash-lite'],
};

const KNOWN: Record<string, string> = {
  ...Object.fromEntries(Object.values(MODELS).flat()),
  // 예전에 고른 모델: 목록에서는 뺐지만 이름은 보여 준다
  'claude-opus-5-5': 'Claude Opus 5.5 (예전 모델)',
  'claude-sonnet-5-5': 'Claude Sonnet 5.5 (예전 모델)',
  'gpt-6.1-sol': 'GPT-6.1 Sol (예전 모델)',
  'gpt-5.6-luna': 'GPT-5.6 Luna (예전 모델)',
  'gpt-5.6-terra': 'GPT-5.6 Terra (예전 모델)',
  'gpt-5.6-sol': 'GPT-5.6 Sol (예전 모델)',
};
/** 모델 id → 보기 좋은 이름 */
export function modelLabel(m: string): string {
  return (KNOWN[m] ?? m).replace(/ \(.*\)$/, '');
}

type ModelField = 'model' | 'geminiModel' | 'openaiModel';
const INFO: Record<
  AiProvider,
  { help: string; keyField: keyof Secrets; modelField: ModelField; placeholder: string; where: [string, string]; keyHint: string }
> = {
  claude: {
    help: '사진 판정이 꼼꼼해요. Haiku 5.5가 가장 싸요.',
    keyField: 'claudeApiKey',
    modelField: 'model',
    placeholder: 'sk-ant-…',
    where: ['https://console.anthropic.com/settings/keys', 'console.anthropic.com'],
    keyHint: 'API 키 → 키 만들기, sk-ant- 로 시작. Console의 「한도」에서 월 사용 한도를 걸어 두세요.',
  },
  gemini: {
    help: '무료 키로 쓸 수 있어요 (느리고 한도가 있어요). 무료 한도에서는 보낸 사진·글을 구글이 개선에 쓸 수 있어요.',
    keyField: 'geminiApiKey',
    modelField: 'geminiModel',
    placeholder: 'AQ.… 또는 AIza…',
    where: ['https://aistudio.google.com/apikey', 'aistudio.google.com/apikey'],
    keyHint: '「API 키 만들기」, AQ. 또는 AIza 로 시작. 결제 정보 없는 프로젝트의 키가 안전해요.',
  },
  openai: {
    help: 'GPT 모델. 미리 충전한 크레딧만큼 써요 (충전 안 하면 안 돼요).',
    keyField: 'openaiApiKey',
    modelField: 'openaiModel',
    placeholder: 'sk-proj-… 또는 sk-…',
    where: ['https://platform.openai.com/api-keys', 'platform.openai.com/api-keys'],
    keyHint: '「Create new secret key」, sk- 로 시작. Billing 에서 충전하고 「Usage limits」로 한도를 걸어 두세요.',
  },
};

type G = Pick<GlobalSettings, 'provider' | 'model' | 'geminiModel' | 'openaiModel' | 'aiRoutes'>;

/** AI 회사·키·모델·기능별 AI. 처음 설정(compact)과 「설정 → AI」에서 같이 쓴다. 서비스 모드에서는 안 보인다 (운영자만 고른다) */
export function AiFields({
  g,
  set,
  sec,
  setSec,
  toast,
  compact,
}: {
  g: G;
  set: (p: Partial<GlobalSettings>) => void;
  sec: Secrets;
  setSec: (p: Partial<Secrets>) => void;
  toast: (m: string, k?: 'ok' | 'err') => void;
  compact?: boolean;
}) {
  const [open, setOpen] = useState<AiProvider | null>(() => (keyFor(g.provider, sec) ? null : g.provider));
  const [lists, setLists] = useState<Partial<Record<AiProvider, string[]>>>({});
  const has = (p: AiProvider) => !!keyFor(p, sec);

  return (
    <div class="ai-fields">
      <div class="ai-step">
        <span class="step-no">1</span>
        <div>
          <b>AI 키 넣기</b>
          <div class="muted small">하나만 있어도 돼요. 여러 회사 키를 넣으면 기능마다 다른 AI를 골라 쓸 수 있어요.</div>
        </div>
      </div>
      <div class="key-list">
        {AI_PROVIDERS.map((p) => (
          <ProviderKey
            key={p}
            p={p}
            g={g}
            set={set}
            sec={sec}
            setSec={setSec}
            toast={toast}
            open={open === p}
            toggle={() => setOpen(open === p ? null : p)}
            list={lists[p] ?? []}
            setList={(l) => setLists((x) => ({ ...x, [p]: l }))}
          />
        ))}
      </div>

      <div class="ai-step">
        <span class="step-no">2</span>
        <div>
          <b>기본 AI 고르기</b>
          <div class="muted small">기능별로 따로 고르지 않은 곳은 모두 이 AI가 해요.</div>
        </div>
      </div>
      <div class="choice-grid three">
        {AI_PROVIDERS.map((p) => (
          <button key={p} type="button" class={`choice ${g.provider === p ? 'on' : ''}`} onClick={() => set({ provider: p })}>
            <b>
              <span class={`prov-dot p-${p}`} />
              {PROVIDER_LABEL[p]}
            </b>
            <span class="muted small">{modelLabel(defaultModelFor(p, g))}</span>
            <span class={`pill ${has(p) ? 'ok' : 'warn'}`}>{has(p) ? '키 있음' : '키 없음'}</span>
          </button>
        ))}
      </div>
      {!has(g.provider) && (
        <div class="alert warn small">
          기본 AI로 고른 {PROVIDER_LABEL[g.provider]}의 키가 없어요. 위에서 키를 넣거나, 키가 있는 회사를 골라 주세요.
        </div>
      )}

      {!compact && <FeatureRoutes g={g} set={set} sec={sec} lists={lists} />}
    </div>
  );
}

/** 총괄 페이지: 모든 선생님이 쓸 AI. offered: 서버에 키가 있는 회사 */
export function OperatorAiFields({ g, set, offered }: { g: ServiceAi; set: (p: Partial<ServiceAi>) => void; offered: AiProvider[] }) {
  // FeatureRoutes 는 키가 있는 회사인지 보고 고르게 한다. 키는 서버에 있으니 있다는 표시만 넣는다
  const sec = Object.fromEntries(offered.map((p) => [INFO[p].keyField, 'server'])) as unknown as Secrets;
  return (
    <div class="ai-fields">
      <div class="ai-step">
        <span class="step-no">1</span>
        <div>
          <b>기본 AI 고르기</b>
          <div class="muted small">기능별로 따로 고르지 않은 곳은 모두 이 AI가 해요.</div>
        </div>
      </div>
      <div class="choice-grid three">
        {offered.map((p) => (
          <button key={p} type="button" class={`choice ${g.provider === p ? 'on' : ''}`} aria-pressed={g.provider === p} onClick={() => set({ provider: p })}>
            <b>
              <span class={`prov-dot p-${p}`} />
              {PROVIDER_LABEL[p]}
            </b>
            <span class="muted small">{modelLabel(defaultModelFor(p, g))}</span>
          </button>
        ))}
      </div>
      <div class="ai-step">
        <span class="step-no">2</span>
        <div>
          <b>회사별 기본 모델</b>
          <div class="muted small">「기본 모델」로 둔 곳과, 아직 예전 모델을 부르는 기기가 이 모델을 써요.</div>
        </div>
      </div>
      <div class="grid2">
        {offered.map((p) => (
          <label key={p}>
            {PROVIDER_LABEL[p]}
            <ModelInput value={defaultModelFor(p, g)} options={MODELS[p]} placeholder="" onChange={(v) => set({ [INFO[p].modelField]: v })} />
          </label>
        ))}
      </div>
      <FeatureRoutes g={g} set={set} sec={sec} lists={{}} providers={offered} />
    </div>
  );
}

function ProviderKey({
  p,
  g,
  set,
  sec,
  setSec,
  toast,
  open,
  toggle,
  list,
  setList,
}: {
  p: AiProvider;
  g: G;
  set: (x: Partial<GlobalSettings>) => void;
  sec: Secrets;
  setSec: (x: Partial<Secrets>) => void;
  toast: (m: string, k?: 'ok' | 'err') => void;
  open: boolean;
  toggle: () => void;
  list: string[];
  setList: (l: string[]) => void;
}) {
  const info = INFO[p];
  const [busy, setBusy] = useState(false);
  const key = keyFor(p, sec);
  const model = defaultModelFor(p, g);

  async function test() {
    setBusy(true);
    try {
      const r = await testKey({ provider: p, apiKey: key, model });
      toast(`${PROVIDER_LABEL[p]}: ${r}`);
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  async function load() {
    setBusy(true);
    try {
      const l = p === 'gemini' ? await listGeminiModels(key) : await listOpenAiModels(key);
      setList(l);
      toast(l.length ? `모델 ${l.length}개를 찾았어요` : '쓸 수 있는 모델이 없어요', l.length ? 'ok' : 'err');
    } catch (e) {
      toast((e as Error).message, 'err');
    } finally {
      setBusy(false);
    }
  }

  // 목록을 불러왔으면, 이 키에서 안 보이는 모델에 표시
  const known = MODELS[p].map(([m]) => m);
  const options: [string, string][] = [
    ...MODELS[p].map(([m, l]): [string, string] => [m, list.length && !list.includes(m) ? `${l} · 이 키에서 안 보임` : l]),
    ...list.filter((m) => !known.includes(m)).map((m): [string, string] => [m, KNOWN[m] ?? m]),
  ];

  return (
    <div class={`key-card ${open ? 'open' : ''}`}>
      <button type="button" class="key-head" onClick={toggle} aria-expanded={open}>
        <span class={`prov-dot p-${p}`} />
        <span class="grow">
          <b>{PROVIDER_LABEL[p]}</b>
          <span class="muted small"> · {modelLabel(model)}</span>
        </span>
        {g.provider === p && <span class="pill primary">기본</span>}
        <span class={`pill ${key ? 'ok' : ''}`}>{key ? '✓ 키 있음' : '키 없음'}</span>
        <span class="chev">
          <Icon name={open ? 'chevU' : 'chevD'} size={16} />
        </span>
      </button>
      {open && (
        <div class="key-body">
          <p class="muted small">{info.help}</p>
          <label>
            API 키{' '}
            <span class="muted small">
              (<a href={info.where[0]} target="_blank" rel="noreferrer">
                {info.where[1]}
              </a>{' '}
              → {info.keyHint})
            </span>
            <input
              type="password"
              autoComplete="off"
              placeholder={info.placeholder}
              value={(sec[info.keyField] as string | undefined) ?? ''}
              onInput={(e) => setSec({ [info.keyField]: cleanApiKey((e.target as HTMLInputElement).value) } as Partial<Secrets>)}
            />
          </label>
          <label>
            기본 모델
            <ModelInput
              value={model}
              options={options}
              placeholder={p === 'gemini' ? DEFAULT_GEMINI_MODEL : ''}
              onChange={(v) => set({ [info.modelField]: v } as Partial<GlobalSettings>)}
            />
            {p === 'gemini' && <span class="muted small">Carbon·Neon은 결제한 키에서만 돼요. 나머지는 무료 키로도 돼요.</span>}
          </label>
          <div class="row wrap">
            <button type="button" class="btn" disabled={busy || !key} onClick={test}>
              {busy ? '확인 중…' : '연결 테스트'}
            </button>
            {p !== 'claude' && (
              <button type="button" class="btn ghost" disabled={busy || !key} onClick={load}>
                모델 목록
              </button>
            )}
            {p === 'gemini' && key && (
              <a class="btn ghost" href={geminiCheckUrl(key)} target="_blank" rel="noreferrer noopener">
                구글 답 직접 보기
              </a>
            )}
          </div>
          {p === 'gemini' && key && (
            <p class="muted small">
              「연결 테스트」가 안 되면 「구글 답 직접 보기」를 눌러요. 새 창에 gemini 모델 이름들이 보이면 키는 정상이고, <b>error</b> 가 보이면 키가 틀린 거예요.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** 모델 고르기: 알려진 목록에서 고르거나 직접 입력 */
function ModelInput({ value, options, placeholder, onChange }: { value: string; options: [string, string][]; placeholder: string; onChange: (v: string) => void }) {
  const [custom, setCustom] = useState(false);
  if (!options.length || custom)
    return (
      <div class="row">
        <input class="grow" value={value} placeholder={placeholder} onInput={(e) => onChange((e.target as HTMLInputElement).value.trim())} />
        {options.length > 0 && (
          <button type="button" class="btn ghost small" onClick={() => setCustom(false)}>
            목록
          </button>
        )}
      </div>
    );
  return (
    <select
      value={value}
      onChange={(e) => {
        const v = (e.target as HTMLSelectElement).value;
        if (v === '__custom__') setCustom(true);
        else onChange(v);
      }}
    >
      {!options.some(([v]) => v === value) && <option value={value}>{KNOWN[value] ?? value}</option>}
      {options.map(([v, l]) => (
        <option key={v} value={v}>
          {l}
        </option>
      ))}
      <option value="__custom__">직접 입력…</option>
    </select>
  );
}

const enc = (r: AiRoute | undefined) => (r ? `${r.provider}:${r.model}` : '');

/** 기능마다 다른 AI 고르기 */
function FeatureRoutes({
  g,
  set,
  sec,
  lists,
  providers = AI_PROVIDERS,
}: {
  g: G;
  set: (x: Partial<ServiceAi>) => void;
  sec: Secrets;
  lists: Partial<Record<AiProvider, string[]>>;
  providers?: AiProvider[];
}) {
  const routes = g.aiRoutes ?? {};
  const has = (p: AiProvider) => !!keyFor(p, sec);
  const modelsOf = (p: AiProvider): string[] => {
    return [...new Set([...MODELS[p].map(([m]) => m), ...(lists[p] ?? [])])];
  };
  const setRoute = (f: AiFeature, v: string) => {
    const next = { ...routes };
    if (!v) delete next[f];
    else {
      const i = v.indexOf(':');
      next[f] = { provider: v.slice(0, i) as AiProvider, model: v.slice(i + 1) };
    }
    set({ aiRoutes: next });
  };

  /** 가성비 추천: 사진 판정만 꼼꼼한 모델, 나머지는 가장 싼 모델 */
  const best = [g.provider, ...providers].find(has);
  function recommend(p: AiProvider) {
    const [photo, rest] = RECOMMENDED[p];
    set({ aiRoutes: Object.fromEntries(AI_FEATURES.map((f) => [f.id, { provider: p, model: f.id === 'photo' ? photo : rest }])) });
  }

  return (
    <>
      <div class="ai-step">
        <span class="step-no">3</span>
        <div>
          <b>기능마다 AI 고르기 (선택)</b>
          <div class="muted small">「기본 AI」로 두면 위에서 고른 기본 AI가 해요. 고른 회사의 키가 없으면 기본 AI로 해요.</div>
        </div>
      </div>
      <div class="route-list">
        {AI_FEATURES.map((f) => {
          const r = routes[f.id];
          const eff = routeFor(g, f.id);
          const cur = enc(r);
          return (
            <div key={f.id} class="route-row">
              <div class="route-name">
                <b>{f.label}</b>
                <span class="muted small">{f.help}</span>
              </div>
              <div class="route-pick">
                <select value={cur} aria-label={`${f.label}에 쓸 AI`} onChange={(e) => setRoute(f.id, (e.target as HTMLSelectElement).value)}>
                  <option value="">
                    기본 AI ({PROVIDER_LABEL[g.provider]} · {modelLabel(defaultModelFor(g.provider, g))})
                  </option>
                  {providers.map((p) => {
                    const ms = modelsOf(p);
                    const extra = r && r.provider === p && r.model && !ms.includes(r.model) ? [r.model] : [];
                    return (
                      <optgroup key={p} label={`${PROVIDER_LABEL[p]}${has(p) ? '' : ' (키 없음)'}`}>
                        <option value={`${p}:`}>
                          {PROVIDER_LABEL[p]} 기본 모델 ({modelLabel(defaultModelFor(p, g))})
                        </option>
                        {[...ms, ...extra].map((m) => (
                          <option key={m} value={`${p}:${m}`}>
                            {KNOWN[m] ?? m}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>
                <span class="muted small">{estimateLabel(f.id, eff.provider, eff.model)}</span>
              </div>
              {r && !has(r.provider) && <div class="alert warn small">{PROVIDER_LABEL[r.provider]} 키가 없어서 지금은 기본 AI로 해요.</div>}
            </div>
          );
        })}
      </div>
      <div class="row wrap">
        <button type="button" class="btn ghost" onClick={() => best && recommend(best)} disabled={!best}>
          가성비 추천으로 채우기
        </button>
        <button type="button" class="btn ghost" onClick={() => set({ aiRoutes: {} })} disabled={!Object.keys(routes).length}>
          모두 기본 AI로
        </button>
      </div>
      <p class="muted small">
        가성비 추천: 사진 판정만 꼼꼼한 모델({modelLabel(RECOMMENDED[best ?? 'claude'][0])}), 나머지는 가장 싼 모델({modelLabel(RECOMMENDED[best ?? 'claude'][1])}). 값은 각 회사가 공개한
        가격(달러)으로 어림한 거예요.
      </p>
    </>
  );
}
