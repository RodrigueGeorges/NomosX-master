/**
 * v2 §5 — verification + publication gate. Six controls total in v2;
 * this step holds three: fact-check by a non-writer family, counter-
 * analysis with ≤1 targeted repair, final judge (Sonnet). On failure the
 * note is held (held-retry 20h exists in the dispatcher layer).
 */

import { callLLM } from '../llm/unified-llm';
import { factChecker } from '../agent/fact-checker';
import { kimiReplacement, type Dossier } from './research';
import type { AggregateResult } from './forecast';
import type { V2Note } from './write';

export interface VerifyResult {
  verdict: 'publish' | 'held';
  reasons: string[];
  repaired: boolean;
  costUsd: number;
}

export async function verifyNote(question: string, note: V2Note, dossier: Dossier, agg: AggregateResult): Promise<VerifyResult> {
  const reasons: string[] = [];
  let costUsd = 0;

  // 1. Numeric fact-check (existing checker, deepseek-tagged sources vs
  //    kimi-written text — different families by construction).
  const fc = await factChecker(note.markdown, dossier.sources.map((s, i) => ({
    id: `v2-${i}`, title: s.title, abstract: s.text, url: s.url,
  })), 'kimi' as any);
  costUsd += fc.costUsd;
  if (fc.fatalIssues > 0) reasons.push(`${fc.fatalIssues} fatal factual discrepancies`);

  // 2. Counter-analysis — strongest objection; ONE targeted repair allowed.
  const ca = await callLLM({
    provider: 'google', model: 'gemini-3.8-flash', // v13: deepseek revoked — judge-class stays off the glm producer family
    jsonMode: true, maxTokens: 1200, temperature: 0.3,
    messages: [
      { role: 'system', content: 'You are the counter-analyst. Give the SINGLE strongest objection to this forecast note — factual, probabilistic, or framing. Reply ONLY JSON {"severity":"minor|major|fatal","objection":"...","fixable":true|false}.' },
      { role: 'user', content: `QUESTION: ${question} (aggregated p=${Math.round(agg.probability * 100)}%)\n\nNOTE:\n${note.markdown.slice(0, 8000)}` },
    ],
  });
  costUsd += (ca as any).costUsd ?? 0;
  let objection: any = {};
  try { objection = JSON.parse(ca.content); } catch { /* unparseable → treat minor */ }

  let repaired = false;
  if (objection.severity === 'major' && objection.fixable) {
    const fix = await callLLM({
      ...kimiReplacement(),
      maxTokens: 6000, temperature: 0.3,
      messages: [
        { role: 'system', content: `Apply the counter-analyst's objection to the note. Minimal edit. Never change the probability ${Math.round(agg.probability * 100)}%.` },
        { role: 'user', content: `OBJECTION: ${objection.objection}\n\nNOTE:\n${note.markdown}` },
      ],
    });
    costUsd += (fix as any).costUsd ?? 0;
    if (fix.content.trim().length > 100) { note.markdown = fix.content.trim(); repaired = true; }
  } else if (objection.severity === 'fatal') {
    reasons.push(`fatal objection: ${String(objection.objection).slice(0, 200)}`);
  }

  // 3. Final judge — Sonnet, a family distinct from writer (kimi) and
  //    counter-analyst (deepseek).
  const fj = await callLLM({
    provider: 'anthropic', model: 'claude-sonnet-5-5',
    jsonMode: true, maxTokens: 800, temperature: 0.2,
    messages: [
      { role: 'system', content: 'You are the final judge of a forecast note. Publish iff: the written probability matches the aggregate, claims are sourced or labelled judgement, the note answers the question. Reply ONLY JSON {"verdict":"publish|held","reasons":["..."]}.' },
      { role: 'user', content: `QUESTION: ${question}\nAGGREGATE p=${Math.round(agg.probability * 100)}%\nWRITTEN p: ${note.markdown.match(/(\d+)\s*%/)?.[1] ?? '?'}%\n\nNOTE (excerpt):\n${note.markdown.slice(0, 6000)}` },
    ],
  });
  costUsd += (fj as any).costUsd ?? 0;
  try {
    const j = JSON.parse(fj.content);
    if (j.verdict !== 'publish') reasons.push(...(j.reasons ?? ['judge: held']));
  } catch {
    reasons.push('final judge unparseable — fail closed');
  }

  return { verdict: reasons.length === 0 ? 'publish' : 'held', reasons, repaired, costUsd };
}
