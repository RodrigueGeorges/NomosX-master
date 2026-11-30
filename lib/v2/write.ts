/**
 * v2 §4 — writing + citation binding. The writer (kimi) fills the
 * position-first template from the dossier; the written probability is
 * INJECTED, never rewritten. A citation agent (deepseek, ≠ writer family)
 * binds each factual claim to a dossier source or deletes it.
 *
 * Citations use the repo-wide [SRC-N] format — the fact-checker,
 * citation-filter and citation-repair all key on it.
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
const FLOOR_WORDS = 1800;

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

export async function writeNote(question: string, dossier: Dossier, agg: AggregateResult): Promise<V2Note> {
  const pct = Math.round(agg.probability * 100);
  const src = dossier.sources.slice(0, 30)
    .map((s, i) => `[SRC-${i}] (${s.date ?? 'n.d.'}) ${s.title} — ${s.url ?? s.source}`)
    .join('\n');
  const members = agg.members.filter(m => m.probability !== null)
    .map(m => `- ${m.member}: ${Math.round((m.probability as number) * 100)}%`).join('\n');

  const r = await callLLM({
    provider: 'kimi', model: 'kimi-k3.1-pro',
    maxTokens: 8000, temperature: 0.4,
    messages: [
      { role: 'system', content: `You write a NomosX forecast note. STRICT template, target ${TARGET_WORDS} words, hard cap ${CAP_WORDS}:
# <title>
## Position — ONE paragraph: the probability (${pct}%), what it means, the single strongest reason.
## Outside view — base rates, historical analogues, comparable resolved cases (develop with concrete numbers and named precedents).
## Drivers — what moves the probability, with evidence (develop each driver with its citation).
## What would change our mind — concrete falsifiers.
## Indicators to watch — dated, observable.
Rules: the probability ${pct}% appears verbatim in Position and nowhere else claimed differently. Factual claims cite [SRC-N] referencing the SOURCE LIST. Judgement claims are labelled as such. No invented sources. Every section must be substantive — thin one-line sections fail review.` },
      { role: 'user', content: `QUESTION: ${question}\n\nAGGREGATE: ${pct}% (raw ${Math.round(agg.rawMean * 100)}%, spread ${Math.round(agg.spread * 100)}pts${agg.supervisorUsed ? ', supervisor adjudicated' : ''})\nMEMBERS:\n${members}\n\nOUTSIDE VIEW:\n${dossier.outsideView.slice(0, 4000)}\n\nINSIDE VIEW:\n${dossier.insideView.slice(0, 4000)}\n\nSOURCE LIST:\n${src}` },
    ],
  });
  let markdown = r.content.trim();
  let costUsd = (r as any).costUsd ?? 0;

  // Length control — one bounded pass in whichever direction is needed.
  let wc = wordCount(markdown);
  if (wc < FLOOR_WORDS || wc > CAP_WORDS) {
    try {
      const expand = wc < FLOOR_WORDS;
      const fix = await callLLM({
        provider: 'kimi', model: 'kimi-k3.1-pro',
        maxTokens: 8000, temperature: 0.3,
        messages: [
          { role: 'system', content: expand
            ? `This forecast note is too thin (${wc} words, target ${TARGET_WORDS}). Expand it toward the target using ONLY the dossier material below — develop Outside view with concrete base rates and named precedents, develop each driver with its evidence, add dated indicators. Keep the template, keep the probability ${pct}% verbatim, keep [SRC-N] citations. Full corrected note only.`
            : `This forecast note is too long (${wc} words, cap ${CAP_WORDS}). Compress toward ${TARGET_WORDS} while keeping the template sections, the probability ${pct}% verbatim, and all [SRC-N] citations. Full corrected note only.` },
          { role: 'user', content: `NOTE:\n${markdown}\n\nOUTSIDE VIEW:\n${dossier.outsideView.slice(0, 4000)}\n\nINSIDE VIEW:\n${dossier.insideView.slice(0, 4000)}\n\nSOURCE LIST:\n${src}` },
        ],
      });
      const fixed = fix.content.trim();
      if (fixed.length > 500 && /\d+\s*%/.test(fixed)) { markdown = fixed; wc = wordCount(markdown); }
      costUsd += (fix as any).costUsd ?? 0;
    } catch { /* keep original length */ }
  }

  // Citation pass (≠ writer family): verify each [SRC-N] binding; unsupported
  // factual claims are re-labelled as judgement or removed.
  try {
    const c = await callLLM({
      provider: 'deepseek', model: 'deepseek-v4-pro',
      maxTokens: 8000, temperature: 0.2,
      messages: [
        { role: 'system', content: 'You are the citation agent. For each factual claim in the note, check it is supported by the cited [SRC-N] source text. Reply with the FULL corrected note only: claims lacking source support are rephrased as explicit judgement ("We judge…") or deleted. Never change the probability, keep the [SRC-N] format.' },
        { role: 'user', content: `NOTE:\n${markdown}\n\nSOURCE LIST:\n${dossier.sources.slice(0, 30).map((s, i) => `[SRC-${i}] ${s.title} — ${s.text.slice(0, 300)}`).join('\n')}` },
      ],
    });
    if (c.content.trim().length > markdown.length * 0.4) markdown = c.content.trim();
    costUsd += (c as any).costUsd ?? 0;
  } catch { /* keep unverified draft */ }

  // Deterministic probability alignment (§4.3): the written number IS the
  // aggregate — never left to the model. If the Position section lacks it,
  // inject it verbatim.
  if (!markdown.includes(`${pct}%`)) {
    markdown = markdown.replace(/^(##\s*Position[^\n]*\n)/m,
      `$1\n**Our probability: ${pct}%.**\n`);
  }

  const words = wordCount(markdown);
  return {
    title: markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? question.slice(0, 80),
    markdown, wordCount: words,
    citedSources: [...new Set([...markdown.matchAll(/\[SRC-(\d+)\]/g)].map(m => Number(m[1])))],
    costUsd,
  };
}
