import { useEffect, useState } from 'preact/hooks';
import { useApp } from '../state';
import type { AiFeature, Person, UsageDoc } from '../types';
import { AI_FEATURES, PROVIDER_LABEL } from '../types';
import { costWon, wonLabel } from '../prices';
import { modelLabel } from './AiFields';
import { dateKey } from '../util';

const FEATURE_LABEL: Record<string, string> = Object.fromEntries(AI_FEATURES.map((f) => [f.id, f.label]));

function shiftMonth(m: string, d: number): string {
  const [y, mo] = m.split('-').map(Number);
  const t = new Date(y, mo - 1 + d, 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
}

interface Agg {
  n: number;
  inTok: number;
  outTok: number;
  won: number;
  unknown: number; // 가격을 모르는 호출 수
}
const empty = (): Agg => ({ n: 0, inTok: 0, outTok: 0, won: 0, unknown: 0 });
function add(a: Agg, u: UsageDoc) {
  a.n++;
  a.inTok += u.inTok;
  a.outTok += u.outTok;
  const w = costWon(u.model, u.inTok, u.outTok);
  if (w === null) a.unknown++;
  else a.won += w;
}

const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));

/** 이번 달 AI 사용량·비용 어림 (모든 사람 합계) */
export function AiUsageCard() {
  const { hub, people } = useApp();
  const [month, setMonth] = useState(dateKey().slice(0, 7));
  const [rows, setRows] = useState<{ person: Person; list: UsageDoc[] }[] | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    let alive = true;
    setRows(null);
    setErr('');
    Promise.all(people.map(async (p) => ({ person: p, list: await hub.person(p.id).readUsage(month) })))
      .then((r) => alive && setRows(r))
      .catch((e) => alive && setErr((e as Error).message));
    return () => {
      alive = false;
    };
  }, [hub, people, month]);

  const all = rows?.flatMap((r) => r.list) ?? [];
  const total = empty();
  const byFeature = new Map<string, Agg>();
  const byModel = new Map<string, Agg & { provider: string; model: string }>();
  for (const u of all) {
    add(total, u);
    const f = byFeature.get(u.feature || '') ?? empty();
    add(f, u);
    byFeature.set(u.feature || '', f);
    const k = `${u.provider}|${u.model}`;
    const m = byModel.get(k) ?? { ...empty(), provider: u.provider, model: u.model };
    add(m, u);
    byModel.set(k, m);
  }
  const max = Math.max(1, ...[...byFeature.values()].map((a) => a.won));
  const thisMonth = month === dateKey().slice(0, 7);

  return (
    <section class="card">
      <div class="card-head">
        <h3>📊 AI 사용량 · 비용</h3>
        <div class="seg small">
          <button type="button" onClick={() => setMonth(shiftMonth(month, -1))} aria-label="지난달">
            ◀
          </button>
          <button type="button" class="on" onClick={() => setMonth(dateKey().slice(0, 7))}>
            {month.replace('-', '년 ')}월
          </button>
          <button type="button" disabled={thisMonth} onClick={() => setMonth(shiftMonth(month, 1))} aria-label="다음 달">
            ▶
          </button>
        </div>
      </div>
      {err && <div class="alert err small">{err}</div>}
      {!rows && !err && <p class="muted small">불러오는 중…</p>}
      {rows && (
        <>
          <div class="usage-total">
            <div>
              <div class="muted small">{thisMonth ? '이번 달' : month.replace('-', '년 ') + '월'} 대략</div>
              <div class="usage-won">{wonLabel(total.won)}</div>
            </div>
            <div class="usage-sub muted small">
              {total.n.toLocaleString('ko-KR')}번 · 토큰 {tok(total.inTok)} 입력 / {tok(total.outTok)} 출력
              {total.unknown > 0 && <div>가격을 모르는 모델(제미나이 등) {total.unknown}번은 빠졌어요. 무료 키면 0원이에요.</div>}
            </div>
          </div>
          {all.length === 0 ? (
            <p class="muted small">아직 기록이 없어요. 이번 업데이트부터 모든 기기(태블릿·PC·아이폰·이 매니저)가 AI를 쓸 때마다 남겨요.</p>
          ) : (
            <>
              <h4>기능별</h4>
              <div class="bars">
                {AI_FEATURES.map((f) => f.id as AiFeature | '')
                  .concat([''])
                  .filter((id) => byFeature.has(id))
                  .map((id) => {
                    const a = byFeature.get(id)!;
                    return (
                      <div key={id} class="bar-row">
                        <span class="bar-label">{FEATURE_LABEL[id] ?? '🔧 기타 (연결 테스트 등)'}</span>
                        <span class="bar-track">
                          <span class="bar-fill" style={{ width: `${Math.max(3, (a.won / max) * 100)}%` }} />
                        </span>
                        <span class="bar-val">
                          {wonLabel(a.won)} <span class="muted">· {a.n}번</span>
                        </span>
                      </div>
                    );
                  })}
              </div>
              <h4>모델별</h4>
              <table class="table small">
                <thead>
                  <tr>
                    <th>모델</th>
                    <th>횟수</th>
                    <th>토큰 (입력/출력)</th>
                    <th>비용</th>
                  </tr>
                </thead>
                <tbody>
                  {[...byModel.values()]
                    .sort((a, b) => b.won - a.won || b.n - a.n)
                    .map((m) => (
                      <tr key={m.provider + m.model}>
                        <td>
                          {PROVIDER_LABEL[m.provider as keyof typeof PROVIDER_LABEL] ?? m.provider} · {modelLabel(m.model)}
                        </td>
                        <td>{m.n}</td>
                        <td>
                          {tok(m.inTok)} / {tok(m.outTok)}
                        </td>
                        <td>{m.unknown === m.n ? (m.provider === 'gemini' ? '무료면 0원' : '가격 모름') : wonLabel(m.won)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
              {rows.length > 1 && (
                <>
                  <h4>사람별</h4>
                  <ul class="plain small">
                    {rows
                      .map((r) => {
                        const a = empty();
                        r.list.forEach((u) => add(a, u));
                        return { r, a };
                      })
                      .filter(({ a }) => a.n > 0)
                      .sort((x, y) => y.a.won - x.a.won)
                      .map(({ r, a }) => (
                        <li key={r.person.id}>
                          <b>{r.person.name}</b> {wonLabel(a.won)} <span class="muted">· {a.n}번</span>
                        </li>
                      ))}
                  </ul>
                </>
              )}
            </>
          )}
          <p class="muted small">실제 청구액은 각 회사 사이트(Anthropic Console · Google AI Studio · OpenAI Billing)에서 확인해요. 1달러 = 1,450원으로 어림한 값이에요.</p>
        </>
      )}
    </section>
  );
}
