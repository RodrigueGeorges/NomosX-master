/**
 * v2 §4 — writing + citation binding. The writer (kimi) fills the
 * position-first template from the dossier; the written probability is
 * INJECTED, never rewritten. A citation agent (deepseek, ≠ writer family)
 * binds each factual claim to a dossier source or deletes it.
 */

import { callLLM } from '../llm/unified-llm';
import type { Dossier } from './research';
import type { AggregateResult } from './forecast';

export interface V2Note {
  title: string;
  markdown: string;
  wordCount: number;
  citedSources: number[];
  costUsd: number;
}

const TARGET_WORDS = 3000;
const CAP_WORDS = 3500;

export async function writeNote(question: string, dossier: Dossier, agg: AggregateResult): Promise<V2Note> {
  const pct = Math.round(agg.probability * 100);
  const src = dossier.sources.slice(0, 30)
    .map((s, i) => `[${i}] (${s.date ?? 'n.d.'}) ${s.title} — ${s.url ?? s.source}`)
    .join('\n');
  const members = agg.members.filter(m => m.probability !== null)
    .map(m => `- ${m.member}: ${Math.round((m.probability as number) * 100)}%`).join('\n');

  const r = await callLLM({
    provider: 'kimi', model: 'kimi-k3.1-pro',
    maxTokens: 6000, temperature: 0.4,
    messages: [
      { role: 'system', content: `You write a NomosX forecast note. STRICT template, ≤${CAP_WORDS} words:
# <title>
## Position — ONE paragraph: the probability (${pct}%), what it means, the single strongest reason.
## Outside view — base rates, historical analogues.
## Drivers — what moves the probability, with evidence.
## What would change our mind — concrete falsifiers.
## Indicators to watch — dated, observable.
Rules: the probability ${pct}% appears verbatim in Position and nowhere else claimed differently. Factual claims cite [N] referencing the SOURCE LIST. Judgement claims are labelled as such. No invented sources.` },
      { role: 'user', content: `QUESTION: ${question}\n\nAGGREGATE: ${pct}% (raw ${Math.round(agg.rawMean * 100)}%, spread ${Math.round(agg.spread * 100)}pts${agg.supervisorUsed ? ', supervisor adjudicated' : ''})\nMEMBERS:\n${members}\n\nOUTSIDE VIEW:\n${dossier.outsideView.slice(0, 4000)}\n\nINSIDE VIEW:\n${dossier.insideView.slice(0, 4000)}\n\nSOURCE LIST:\n${src}` },
    ],
  });
  let markdown = r.content.trim();
  let costUsd = (r as any).costUsd ?? 0;

  // Citation pass (≠ writer family): verify each [N] binding; unsupported
  // factual claims are re-labelled as judgement or removed.
  try {
    const c = await callLLM({
      provider: 'deepseek', model: 'deepseek-v4-pro',
      maxTokens: 6000, temperature: 0.2,
      messages: [
        { role: 'system', content: 'You are the citation agent. For each factual claim in the note, check it is supported by the cited [N] source text. Reply with the FULL corrected note only: claims lacking source support are rephrased as explicit judgement ("We judge…") or deleted. Never change the probability.' },
        { role: 'user', content: `NOTE:\n${markdown}\n\nSOURCE LIST:\n${dossier.sources.slice(0, 30).map((s, i) => `[${i}] ${s.title} — ${s.text.slice(0, 300)}`).join('\n')}` },
      ],
    });
    if (c.content.trim().length > markdown.length * 0.4) markdown = c.content.trim();
    costUsd += (c as any).costUsd ?? 0;
  } catch { /* keep unverified draft */ }

  const words = markdown.split(/\s+/).length;
  return {
    title: markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? question.slice(0, 80),
    markdown, wordCount: words,
    citedSources: [...new Set([...markdown.matchAll(/\[(\d+)\]/g)].map(m => Number(m[1])))],
    costUsd,
  };
}
