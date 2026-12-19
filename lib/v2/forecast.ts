/**
 * v2 §3 — five independent forecasts on the research dossier, logit-mean
 * aggregation, supervisor adjudication when spread > 20 points, hierarchical
 * Platt calibration fitted on the backtest, clamps 2–98%.
 *
 * Members on 4 distinct families when funded (errors partially cancel):
 * anthropic/sonnet, kimi substitute (default gemini-3.5-flash-lite while
 * Moonshot credit is exhausted), deepseek-pro, glm substitute (default
 * freepool while z.ai credit is exhausted), + one repeat of the backtest-best
 * available member (default deepseek).
 */

import { callLLM } from '../llm/unified-llm';
import { glmReplacement, kimiReplacement, type Dossier } from './research';

export interface MemberForecast {
  member: string;
  provider: string;
  servedProvider?: string;
  servedModel?: string;
  probability: number | null;
  baseRate: number | null;
  reasoning: string;
  costUsd: number;
}

export interface AggregateResult {
  probability: number;          // final, calibrated, clamped
  rawMean: number;
  spread: number;               // max - min member p
  contested: boolean;
  supervisorUsed: boolean;
  members: MemberForecast[];
  costUsd: number;
}

// Spec §3.1: the 5th member is a second draw of the backtest-best member.
// NOMOSX_V2_FIFTH_MEMBER="provider/model" overrides; deepseek is the default
// while glm credit is exhausted.
const fifth = (() => {
  const spec = process.env.NOMOSX_V2_FIFTH_MEMBER ?? 'deepseek/deepseek-v4-pro';
  const [provider, model] = spec.split('/');
  return { name: `${provider}-2`, provider, model };
})();

const kimiSlot = kimiReplacement();
const kimiSlotName = kimiSlot.provider === 'kimi' ? 'kimi' : kimiSlot.provider;
const glmSlot = glmReplacement();
const glmSlotName = glmSlot.provider === 'glm' ? 'glm' : glmSlot.provider;
const MEMBERS: Array<{ name: string; provider: string; model?: string }> = [
  { name: 'sonnet', provider: 'anthropic', model: 'claude-sonnet-5-5' },
  { name: kimiSlotName, provider: kimiSlot.provider, model: kimiSlot.model },
  { name: 'gemini', provider: 'google', model: 'gemini-3.8-flash' }, // v13: deepseek revoked
  { name: glmSlotName, provider: glmSlot.provider, model: glmSlot.model },
  fifth,
];

const PROMPT = (q: string, d: Dossier, asOf?: string) => [
  { role: 'system' as const, content: `You are a calibrated forecaster.${asOf ? ` Today is ${asOf} — you must ignore any knowledge of events after that date.` : ''} Steps: (1) state the base rate for this question class, (2) list adjustments from the dossier evidence, (3) give a probability. Reply ONLY JSON {"baseRate":0-1,"adjustments":"...","probability":0-1,"reasoning":"≤200 words"}.` },
  { role: 'user' as const, content: `QUESTION: ${q}\n\n${d.belief ? `LEAD BELIEF STATE (research prior — evaluate it, do not copy it):\nposterior=${d.belief.probability.toFixed(2)}\nevidenceFor: ${d.belief.evidenceFor}\nevidenceAgainst: ${d.belief.evidenceAgainst}\nopenQuestions: ${d.belief.openQuestions}\n\n` : ''}OUTSIDE VIEW:\n${d.outsideView.slice(0, 4000)}\n\nINSIDE VIEW:\n${d.insideView.slice(0, 4000)}\n\nKEY SOURCES:\n${d.sources.slice(0, 20).map((s, i) => `[${i}] (${s.date ?? 'n.d.'}) ${s.title} — ${s.text.slice(0, 150)}`).join('\n')}` },
];

async function memberForecast(m: typeof MEMBERS[number], q: string, d: Dossier, asOf?: string): Promise<MemberForecast> {
  try {
    const r = await callLLM({
      provider: m.provider as any, model: m.model,
      jsonMode: true, maxTokens: 1200, temperature: 0.5,
      enableCache: !m.name.endsWith('-2'),
      messages: PROMPT(q, d, asOf),
    });
    const j = JSON.parse(r.content);
    return {
      member: m.name, provider: m.provider,
      servedProvider: r.provider, servedModel: r.model,
      probability: clamp01(Number(j.probability)),
      baseRate: clamp01(Number(j.baseRate)),
      reasoning: String(j.reasoning ?? '').slice(0, 1200),
      costUsd: (r as any).costUsd ?? 0,
    };
  } catch {
    return { member: m.name, provider: m.provider, probability: null, baseRate: null, reasoning: 'failed', costUsd: 0 };
  }
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : NaN);
const logit = (p: number) => Math.log(p / (1 - p));
const invLogit = (x: number) => 1 / (1 + Math.exp(-x));

/** Hierarchical Platt — global slope `a`, per-family intercept in
 * `families` (measured −4.4% brier vs −0.8% for a global fit on resolved
 * ForecastBench data). Unknown family falls back to the global intercept. */
export function calibrate(p: number, family?: string, params = plattParams): number {
  const b = (family ? params.families?.[family] : undefined) ?? params.b;
  const z = params.a * logit(p) + b;
  return invLogit(z);
}
export let plattParams: { a: number; b: number; families?: Record<string, number> } = { a: 1, b: 0 };
export function setPlattParams(a: number, b: number, families?: Record<string, number>) { plattParams = { a, b, families }; }

/** Member weights (inverse-Brier, shrunk toward uniform) — fitted by
 * eval/member-fit.mjs; absent file = uniform. Keyed by base member name. */
export let memberWeights: Record<string, number> = {};
export function setMemberWeights(w: Record<string, number>) { memberWeights = w; }
const weightOf = (name: string) => {
  const base = name.replace(/-2$/, '');
  if (memberWeights[base] !== undefined) return memberWeights[base];
  const fitted = Object.values(memberWeights);
  return fitted.length ? fitted.reduce((s, w) => s + w, 0) / fitted.length : 1;
};

export async function forecast(question: string, dossier: Dossier, opts: { asOf?: string; family?: string } = {}): Promise<AggregateResult> {
  const members = await Promise.all(MEMBERS.map(m => memberForecast(m, question, dossier, opts.asOf)));
  const valid = members.filter(m => m.probability !== null && Number.isFinite(m.probability)) as Array<MemberForecast & { probability: number }>;
  let costUsd = members.reduce((s, m) => s + m.costUsd, 0);
  if (valid.length < 3) throw new Error(`forecast: only ${valid.length}/5 members returned`);

  const ps = valid.map(m => m.probability);
  const spread = Math.max(...ps) - Math.min(...ps);
  // Weighted logit-mean — inverse-Brier weights when fitted, else uniform.
  let wSum = 0, acc = 0;
  for (const m of valid) {
    const w = weightOf(m.member);
    acc += w * logit(Math.min(0.99, Math.max(0.01, m.probability)));
    wSum += w;
  }
  let rawMean = invLogit(acc / wSum);
  let supervisorUsed = false;

  if (spread > 0.20) {
    supervisorUsed = true;
    try {
      const r = await callLLM({
        provider: 'anthropic', model: 'claude-sonnet-5-5',
        jsonMode: true, maxTokens: 900, temperature: 0.3,
        messages: [
          { role: 'system', content: `You adjudicate disagreeing forecasts.${opts.asOf ? ` Today is ${opts.asOf} — ignore post-date knowledge.` : ''} Read the members' probabilities and reasoning, then give the best-calibrated probability. Reply ONLY JSON {"probability":0-1,"why":"≤100 words"}.` },
          { role: 'user', content: `QUESTION: ${question}\n\nMEMBERS:\n${valid.map(m => `- ${m.member}: p=${m.probability} (base rate ${m.baseRate}) — ${m.reasoning.slice(0, 300)}`).join('\n')}\n\nPooled estimate: ${rawMean.toFixed(3)}` },
        ],
      });
      costUsd += (r as any).costUsd ?? 0;
      const j = JSON.parse(r.content);
      const sp = clamp01(Number(j.probability));
      if (Number.isFinite(sp)) rawMean = sp;
    } catch { /* keep pooled value */ }
  }

  const calibrated = calibrate(rawMean, opts.family);
  return {
    probability: Math.min(0.98, Math.max(0.02, calibrated)),
    rawMean, spread, contested: spread > 0.20, supervisorUsed,
    members, costUsd,
  };
}
