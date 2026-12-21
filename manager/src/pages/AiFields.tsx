import { useState } from 'preact/hooks';
import type { AiFeature, AiProvider, AiRoute, GlobalSettings, Secrets } from '../types';
import { AI_FEATURES, AI_PROVIDERS, DEFAULT_GEMINI_MODEL, PROVIDER_LABEL } from '../types';
import { cleanApiKey, defaultModelFor, geminiCheckUrl, keyFor, listGeminiModels, listOpenAiModels, routeFor, testKey } from '../ai';
import { estimateLabel } from '../prices';
import { Icon } from '../icons';
import { isService, serviceCapUsd, serviceProviders } from '../service';

/** 고를 수 있는 AI 회사 (서비스 모드에서는 운영자가 제공하는 회사만) */
const PROVIDERS: AiProvider[] = isService() ? serviceProviders() : AI_PROVIDERS;

export const CLAUDE_MODELS: [string, string][] = [
  ['claude-opus-5-5', 'Claude Opus 5.5 (가장 꼼꼼함)'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5 (빠르고 꼼꼼함)'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5 (가장 저렴·빠름)'],
];

/**
 * OpenAI 모델 (2026년 12월 공개 자료 기준. 공식 페이지를 직접 확인하지 못해서, 키를 넣고 「모델 목록」을 누르면
 * 이 키에서 안 보이는 모델에 표시가 붙는다). GPT-6 계열이 더 새것, GPT-5.6 은 기본값으로 계속 쓴다.
 */
export const OPENAI_MODELS: [string, string][] = [
  ['gpt-6-luna', 'GPT-6 Luna (가장 저렴·빠름)'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra (중간·그림 읽기 좋음)'],
  ['gpt-6.1-sol', 'GPT-6.1 Sol (꼼꼼함)'],
  ['gpt-5.6-luna', 'GPT-5.6 Luna (저렴·빠름, 기본)'],
  ['gpt-5.6-terra', 'GPT-5.6 Terra (중간)'],
  ['gpt-5.6-sol', 'GPT-5.6 Sol (꼼꼼함)'],
];

const KNOWN: Record<string, string> = Object.fromEntries([...CLAUDE_MODELS, ...OPENAI_MODELS]);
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
    help: '사진 판정이 꼼꼼해요. Haiku 5.5는 셋 중 가장 싸요.',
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

/** AI 회사·키·모델·기능별 AI. 처음 설정(compact)과 「설정 → AI」에서 같이 쓴다 */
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
  const has = (p: AiProvider) => (isService() ? PROVIDERS.includes(p) : !!keyFor(p, sec));
  const svc = isService();
  const cap = serviceCapUsd();

  return (
    <div class="ai-fields">
      {svc && (
        <div class="alert small">
          AI는 서비스가 제공해요. 키를 넣을 필요가 없어요{cap ? ` (선생님 한 분당 한 달 $${cap}까지)` : ''}.
        </div>
      )}
      {!svc && (
        <>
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
        </>
      )}

      <div class="ai-step">
        <span class="step-no">{svc ? 1 : 2}</span>
        <div>
          <b>기본 AI 고르기</b>
          <div class="muted small">기능별로 따로 고르지 않은 곳은 모두 이 AI가 해요.</div>
        </div>
      </div>
      <div class="choice-grid three">
        {PROVIDERS.map((p) => (
          <button key={p} type="button" class={`choice ${g.provider === p ? 'on' : ''}`} onClick={() => set({ provider: p })}>
            <b>
              <span class={`prov-dot p-${p}`} />
              {PROVIDER_LABEL[p]}
            </b>
            <span class="muted small">{modelLabel(defaultModelFor(p, g))}</span>
            {!svc && <span class={`pill ${has(p) ? 'ok' : 'warn'}`}>{has(p) ? '키 있음' : '키 없음'}</span>}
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

  const options: [string, string][] =
    p === 'claude'
      ? CLAUDE_MODELS
      : p === 'openai'
        ? [
            // 목록을 불러왔으면, 이 키에서 안 보이는 모델에 표시
            ...OPENAI_MODELS.map(([m, l]): [string, string] => [m, list.length && !list.includes(m) ? `${l} · 이 키에서 안 보임` : l]),
            ...list.filter((m) => !KNOWN[m]).map((m): [string, string] => [m, m]),
          ]
        : list.map((m): [string, string] => [m, m]);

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
            {p === 'gemini' && <span class="muted small">이름에 flash·lite 가 들어간 모델이 빠르고 무료 한도가 넉넉해요.</span>}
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
      {!options.some(([v]) => v === value) && <option value={value}>{value}</option>}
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
function FeatureRoutes({ g, set, sec, lists }: { g: G; set: (x: Partial<GlobalSettings>) => void; sec: Secrets; lists: Partial<Record<AiProvider, string[]>> }) {
  const routes = g.aiRoutes ?? {};
  const has = (p: AiProvider) => !!keyFor(p, sec);
  const modelsOf = (p: AiProvider): string[] => {
    const base = p === 'claude' ? CLAUDE_MODELS.map(([m]) => m) : p === 'openai' ? OPENAI_MODELS.map(([m]) => m) : [];
    return [...new Set([...base, ...(lists[p] ?? [])])];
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
  function recommend() {
    if (has('claude'))
      set({
        aiRoutes: {
          photo: { provider: 'claude', model: 'claude-sonnet-5-5' },
          schedule: { provider: 'claude', model: 'claude-haiku-5-5' },
          quiz: { provider: 'claude', model: 'claude-haiku-5-5' },
          qna: { provider: 'claude', model: 'claude-haiku-5-5' },
          apps: { provider: 'claude', model: 'claude-haiku-5-5' },
          report: { provider: 'claude', model: 'claude-haiku-5-5' },
        },
      });
    else if (has('openai'))
      set({
        aiRoutes: {
          photo: { provider: 'openai', model: 'gpt-5.6-terra' },
          schedule: { provider: 'openai', model: 'gpt-5.6-luna' },
          quiz: { provider: 'openai', model: 'gpt-5.6-luna' },
          qna: { provider: 'openai', model: 'gpt-5.6-luna' },
          apps: { provider: 'openai', model: 'gpt-5.6-luna' },
          report: { provider: 'openai', model: 'gpt-5.6-luna' },
        },
      });
    else set({ aiRoutes: {} });
  }

  return (
    <>
      <div class="ai-step">
        <span class="step-no">3</span>
        <div>
          <b>기능마다 AI 고르기 (선택)</b>
          <div class="muted small">「기본 AI」로 두면 2번에서 고른 AI가 해요. 고른 회사의 키가 없으면 기본 AI로 해요.</div>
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
                <select value={cur} onChange={(e) => setRoute(f.id, (e.target as HTMLSelectElement).value)}>
                  <option value="">
                    기본 AI ({PROVIDER_LABEL[g.provider]} · {modelLabel(defaultModelFor(g.provider, g))})
                  </option>
                  {PROVIDERS.map((p) => {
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
        <button type="button" class="btn ghost" onClick={recommend} disabled={!has('claude') && !has('openai')}>
          가성비 추천으로 채우기
        </button>
        <button type="button" class="btn ghost" onClick={() => set({ aiRoutes: {} })} disabled={!Object.keys(routes).length}>
          모두 기본 AI로
        </button>
      </div>
      <p class="muted small">
        가성비 추천: 사진 판정만 꼼꼼한 모델(Claude Sonnet 5.5 또는 GPT-5.6 Terra), 나머지는 가장 싼 모델(Claude Haiku 5.5 또는 GPT-5.6 Luna). 값은 각 회사가 공개한
        가격(달러)으로 어림한 거예요.
      </p>
    </>
  );
}
