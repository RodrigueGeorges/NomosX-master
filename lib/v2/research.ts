/**
 * v2 §2 — agentic research. A lead agent (Kimi, or the configured substitute)
 * decomposes the verified forecast question into outside-view (base rates, analogues, similar
 * resolved questions) and inside-view (news, decisions, data, markets)
 * sub-questions; sub-agents (DeepSeek Flash) run a bounded tool loop and
 * return ≤600-word syntheses with cited sources.
 *
 * Coverage control: ≥3 recent news, ≥1 official/data series, ≥1 base rate;
 * web facts must be corroborated by 2 independent sources. Miss → lead
 * relaunches one sub-agent on the gap (≤2 refills), else caller replaces
 * the subject.
 */

import { callLLM, type LLMProvider } from '../llm/unified-llm';
import { TOOLS, type Evidence } from './tools';

export interface BeliefState {
  probability: number;
  evidenceFor: string;
  evidenceAgainst: string;
  openQuestions: string;
}

export interface Dossier {
  outsideView: string;
  insideView: string;
  sources: Evidence[];
  gaps: string[];
  costUsd: number;
  toolCounts: Record<string, number>;
  belief?: BeliefState;
}

const SUBAGENT_CALLS = 8;
const REFILL_MAX = 2;
const BELIEF_ENABLED = process.env.NOMOSX_V2_BELIEF !== '0';
const SIMILAR_QUESTIONS_ENABLED = process.env.NOMOSX_V2_SIMILAR_QUESTIONS !== '0';

export function providerReplacement(envName: string, fallbackSpec: string): { provider: LLMProvider; model: string } {
  const spec = process.env[envName] ?? fallbackSpec;
  const [provider, model] = spec.split('/');
  return { provider: provider as LLMProvider, model: model || 'auto' };
}

export function kimiReplacement(): { provider: LLMProvider; model: string } {
  return providerReplacement('NOMOSX_V2_KIMI_SUBSTITUTE', 'google/gemini-3.5-flash-lite');
}

export function researchLeadReplacement(): { provider: LLMProvider; model: string } {
  return providerReplacement('NOMOSX_V2_RESEARCH_LEAD', 'google/gemini-3.1-flash-lite');
}

export function glmReplacement(): { provider: LLMProvider; model: string } {
  return providerReplacement('NOMOSX_V2_GLM_SUBSTITUTE', 'freepool/auto');
}

interface SubQ { view: 'outside' | 'inside'; question: string; }

async function plan(question: string, beforeDate?: string): Promise<SubQ[]> {
  const r = await callLLM({
    ...researchLeadReplacement(),
    jsonMode: true,
    maxTokens: 900,
    temperature: 0.3,
    messages: [
      { role: 'system', content: 'You decompose a forecasting question into research sub-questions. Reply ONLY JSON {"sub":[{"view":"outside"|"inside","question":"..."}]}. outside = base rates, historical analogues, similar resolved questions. inside = current news, decisions, data, market odds. 3-5 sub-questions total, ≥1 outside. If the question is about a specific statistic, index, price, rate or data series, one sub-question MUST explicitly target the official data series (name it).' },
      { role: 'user', content: `Forecast question (research must only use material published before ${beforeDate ?? 'today'}):\n${question}` },
    ],
  });
  try {
    const j = JSON.parse(r.content);
    const subs = (j.sub ?? []).filter((s: any) => s?.question);
    return subs.slice(0, 5).map((s: any) => ({ view: s.view === 'outside' ? 'outside' : 'inside', question: String(s.question).slice(0, 300) }));
  } catch {
    return [{ view: 'outside', question: `Historical base rate and precedents for: ${question}` },
            { view: 'inside', question: `Latest developments relevant to: ${question}` }];
  }
}

const TOOL_CALL_DEADLINE_MS = 45_000;

/** Tolerant command parser — models emit single objects, arrays, or
 *  concatenated {...}{...} objects when they want parallel calls. */
function parseCmds(content: string): any[] {
  try {
    const j = JSON.parse(content);
    return Array.isArray(j) ? j : [j];
  } catch {
    const objs: any[] = [];
    let depth = 0, start = -1;
    for (let k = 0; k < content.length; k++) {
      const ch = content[k];
      if (ch === '{') { if (depth === 0) start = k; depth++; }
      else if (ch === '}') {
        depth--;
        if (depth === 0 && start >= 0) {
          try { objs.push(JSON.parse(content.slice(start, k + 1))); } catch { /* partial object */ }
          start = -1;
        }
      }
    }
    return objs;
  }
}

/** One sub-agent: bounded tool loop (JSON commands), then a synthesis. */
async function subAgent(sq: SubQ, beforeDate?: string, maxCalls = SUBAGENT_CALLS): Promise<{ synthesis: string; sources: Evidence[]; costUsd: number; toolCounts: Record<string, number> }> {
  const sources: Evidence[] = [];
  const emptyCalls: string[] = [];
  const toolCounts: Record<string, number> = {};
  let costUsd = 0;
  let synthesis = '';
  let parseFails = 0;
  const enabledTools = Object.entries(TOOLS).filter(([name]) => name !== 'similar_questions' || SIMILAR_QUESTIONS_ENABLED);
  const enabledToolMap = Object.fromEntries(enabledTools) as Record<string, (typeof TOOLS)[keyof typeof TOOLS]>;
  const toolList = enabledTools.map(([name]) => name).join(', ');
  const similarHint = SIMILAR_QUESTIONS_ENABLED ? ', "similar_questions" for resolved analogues and base-rate frequencies' : '';
  for (let i = 0; i < maxCalls; i++) {
    // jsonMode OFF — unified-llm hard-rejects unparseable JSON in jsonMode,
    // but multi-action replies are concatenated objects (valid input for
    // parseCmds, invalid as a single JSON doc). Hard validation would throw
    // before the tolerant parser ever runs, killing the sub-agent.
    let r: any;
    try {
      r = await callLLM({
        provider: 'glm', model: 'glm-4.5-air', // v13 regime: deepseek revoked — glm fast tier
        maxTokens: 1200, temperature: 0.4,
        messages: [
          { role: 'system', content: `You are a research sub-agent. Available tools: ${toolList}. Reply ONLY JSON: {"action":"tool","tool":"<name>","query":"<query>"} or a JSON ARRAY of up to 3 tool actions to run in parallel, or {"action":"done","synthesis":"<≤600 words, cite sources by index>"}. Only material published before ${beforeDate ?? 'today'} counts. Prefer "data" for statistics/series, "markets" for market-implied odds, "news"+"web" for current events, "scholar" for mechanisms${similarHint}. A tool that returned nothing must not be called again with the same query — pivot to another tool or rephrase.` },
          { role: 'user', content: `Sub-question (${sq.view} view): ${sq.question}\n\nEvidence so far:\n${sources.map((s, i) => `[${i}] (${s.date ?? 'n.d.'}) ${s.title} — ${s.text.slice(0, 200)}`).join('\n') || '(none)'}${emptyCalls.length ? `\n\nEMPTY/FAILED CALLS (do not repeat): ${emptyCalls.join(' | ')}` : ''}` },
        ],
      });
    } catch {
      parseFails++;
      if (parseFails >= 2) break;
      continue;
    }
    costUsd += (r as any).costUsd ?? 0;
    const cmds = parseCmds(r.content);
    // An unparseable reply must not kill the loop — tolerate one wasted
    // turn, break only on the second consecutive failure (the v4 run had
    // sub-agents returning 0 sources from a single bad first reply).
    if (!cmds.length) {
      parseFails++;
      if (parseFails >= 2) break;
      continue;
    }
    parseFails = 0;
    if (cmds.some(c => c?.action === 'done') || i === maxCalls - 1) {
      synthesis = String(cmds.find(c => c?.action === 'done')?.synthesis ?? '').slice(0, 3600);
      break;
    }
    // Models naturally emit several lookups per turn — run up to 3 in
    // parallel instead of burning one loop iteration per tool.
    const acts = cmds.filter(c => c?.action === 'tool' && enabledToolMap[String(c.tool)]).slice(0, 3);
    await Promise.all(acts.map(async cmd => {
      const toolName = String(cmd.tool);
      const tool = enabledToolMap[toolName];
      toolCounts[toolName] = (toolCounts[toolName] ?? 0) + 1;
      try {
        // Hard per-call deadline — a slow provider wave must not stall the
        // loop into the per-question timeout. p.catch swallows late
        // rejections from the race loser (unhandled-rejection crash guard).
        const p = tool({ query: String(cmd.query ?? sq.question).slice(0, 300), beforeDate, limit: 8 });
        p.catch(() => {});
        const found = await Promise.race([
          p,
          new Promise<Evidence[]>((_, rej) => setTimeout(() => rej(new Error('tool deadline')), TOOL_CALL_DEADLINE_MS)),
        ]);
        if (!found.length) emptyCalls.push(`${toolName}(${String(cmd.query).slice(0, 60)})`);
        for (const e of found) if (!sources.some(s => s.url && s.url === e.url)) sources.push(e);
      } catch { emptyCalls.push(`${toolName}(error)`); }
    }));
  }
  return { synthesis, sources: sources.slice(0, 25), costUsd, toolCounts };
}

function coverage(d: Dossier): string[] {
  const gaps: string[] = [];
  // Data-heavy questions (a series answers them) may legitimately lack
  // recent news — don't burn refills chasing an impossible gap.
  const dataHeavy = d.sources.filter(s => s.source.startsWith('data')).length >= 2;
  const recent = d.sources.filter(s => s.source.startsWith('news') && s.date && Date.now() - +new Date(s.date) < 90 * 864e5);
  if (!dataHeavy && recent.length < 3) gaps.push('recent_news');
  if (!d.sources.some(s => s.source.startsWith('data') || /official|gov|central bank|eurostat|insee|fred|world bank/i.test(s.title))) gaps.push('official_or_series');
  if (!/base rate|base-rate|historical frequency|prior|analog/i.test(d.outsideView)) gaps.push('base_rate');
  // Spec §2.3 — key web facts must be corroborated by 2 independent
  // sources. Proxy: the inside view must rest on ≥2 distinct providers.
  const providers = new Set(d.sources.filter(s => s.source.startsWith('news') || s.source.startsWith('web')).map(s => s.source));
  if (d.insideView && providers.size < 2) gaps.push('corroboration');
  return gaps;
}

export async function research(question: string, opts: { beforeDate?: string; runId?: string; seriesKey?: string } = {}): Promise<Dossier> {
  const dossier: Dossier = { outsideView: '', insideView: '', sources: [], gaps: [], costUsd: 0, toolCounts: {} };
  const subs = await plan(question, opts.beforeDate);
  // allSettled — one dying sub-agent must not take the others down.
  const settled = await Promise.allSettled(subs.map(sq => subAgent(sq, opts.beforeDate)));
  const results = settled.map((s, i) => s.status === 'fulfilled' ? s.value : { synthesis: '', sources: [], costUsd: 0, toolCounts: {} });
  for (const r of results) {
    dossier.costUsd += r.costUsd;
    dossier.sources.push(...r.sources);
    for (const [tool, n] of Object.entries(r.toolCounts)) dossier.toolCounts[tool] = (dossier.toolCounts[tool] ?? 0) + n;
  }
  dossier.outsideView = subs.map((s, i) => s.view === 'outside' ? results[i].synthesis : '').filter(Boolean).join('\n\n');
  dossier.insideView = subs.map((s, i) => s.view === 'inside' ? results[i].synthesis : '').filter(Boolean).join('\n\n');

  // Central data pass on the ORIGINAL question — sub-agents write their
  // own queries which miss the macro-series regexes entirely (v6 log:
  // FRED queried for "banking laws", "EBAY stock price"). The series
  // extractor needs the real question phrasing to fire; its evidence
  // (current value, increase/threshold base rates) leads the dossier.
  try {
    const central = await TOOLS.data({ query: question, beforeDate: opts.beforeDate, limit: 10, seriesKey: opts.seriesKey });
    for (const e of central) dossier.sources.push(e);
  } catch { /* data wave optional */ }

  dossier.gaps = coverage(dossier);
  const budget = Number(process.env.NOMOSX_V2_RESEARCH_BUDGET_USD ?? 0.5);
  for (let i = 0; i < REFILL_MAX && dossier.gaps.length && dossier.costUsd < budget; i++) {
    const gap = dossier.gaps[0];
    const r = await subAgent({ view: gap === 'base_rate' ? 'outside' : 'inside', question: `Find ${gap.replace(/_/g, ' ')} evidence for: ${question}` }, opts.beforeDate, 4);
    dossier.costUsd += r.costUsd;
    dossier.sources.push(...r.sources);
    for (const [tool, n] of Object.entries(r.toolCounts)) dossier.toolCounts[tool] = (dossier.toolCounts[tool] ?? 0) + n;
    if (gap === 'base_rate') dossier.outsideView += '\n\n' + r.synthesis;
    else dossier.insideView += '\n\n' + r.synthesis;
    dossier.gaps = coverage(dossier);
  }
  // Belief state (Bayesian Linguistic Forecaster brick) — the lead agent
  // compresses the dossier into a posterior + evidence for/against. This
  // state, not raw pages, is what the forecasters receive as a prior.
  if (BELIEF_ENABLED && dossier.costUsd < budget && (dossier.outsideView || dossier.insideView)) {
    try {
      const br = await callLLM({
        ...researchLeadReplacement(),
        jsonMode: true, maxTokens: 700, temperature: 0.3,
        messages: [
          { role: 'system', content: `You are the lead research agent maintaining a belief state. Given the evidence dossier, output your current posterior. Reply ONLY JSON {"probability":0-1,"evidenceFor":"≤120 words","evidenceAgainst":"≤120 words","openQuestions":"≤60 words"}.${opts.beforeDate ? ` Today is ${opts.beforeDate} — ignore anything after.` : ''}` },
          { role: 'user', content: `QUESTION: ${question}

OUTSIDE VIEW:
${dossier.outsideView.slice(0, 3000)}

INSIDE VIEW:
${dossier.insideView.slice(0, 3000)}` },
        ],
      });
      dossier.costUsd += (br as any).costUsd ?? 0;
      const bj = JSON.parse(br.content);
      const bp = Number(bj.probability);
      if (Number.isFinite(bp)) {
        dossier.belief = {
          probability: Math.min(0.98, Math.max(0.02, bp)),
          evidenceFor: String(bj.evidenceFor ?? '').slice(0, 800),
          evidenceAgainst: String(bj.evidenceAgainst ?? '').slice(0, 800),
          openQuestions: String(bj.openQuestions ?? '').slice(0, 400),
        };
      }
    } catch { /* belief state optional — forecasters fall back to raw views */ }
  }

  // Dossier-level dedup — sub-agents dedup internally, not across each other.
  const seen = new Set<string>();
  dossier.sources = dossier.sources.filter(s => {
    const k = (s.url ?? `${s.source}|${s.title}`).toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  // Rank sources for the forecast/write prompts: series values and market
  // odds carry the load-bearing numbers — they lead, narrative follows.
  const rank = (s: Evidence) =>
    s.source.startsWith('data:macro') ? 0
    : s.source.startsWith('markets') ? 1
    : s.source.startsWith('data') ? 2
    : s.source.startsWith('news') || s.source.startsWith('web') ? 3 : 4;
  dossier.sources.sort((a, b) => rank(a) - rank(b));
  return dossier;
}
