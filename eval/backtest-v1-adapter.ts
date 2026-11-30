/**
 * v1 backtest adapter — runs the EXISTING agentic forecaster ensemble on a
 * bank question. The question's own background + resolution criteria become
 * the evidence cards (no live retrieval — that is what v2 changes; this
 * measures the v1 forecaster core as-is). Uncertainties collapse to a single
 * link: the question itself.
 *
 * Loaded via dynamic import under tsx only.
 */
import { runAgenticForecasters } from '../lib/agent/agentic-forecasters';
import type { SwarmSourceCard, UncertainLink } from '../lib/agent/swarm-forecaster';

export interface BankQuestion {
  id: string; source: string; domain: string;
  question: string; background: string; resolutionCriteria: string;
  url: string | null; forecastDueDate: string; resolutionDate: string; resolvedTo: number;
}

function cardsFrom(q: BankQuestion): SwarmSourceCard[] {
  const chunks: Array<{ title: string; excerpt: string; url: string | null }> = [];
  // Chunk the provided background into evidence cards (pre-dated material
  // only — the bank's background is the question author's, written before
  // forecast_due_date, so no leakage).
  const bg = (q.background ?? '').trim();
  if (bg) {
    const paras = bg.split(/\n{2,}|\.\s+(?=[A-Z])/).map(s => s.trim()).filter(s => s.length > 80);
    for (const p of paras.slice(0, 8)) {
      chunks.push({ title: `Background: ${q.question.slice(0, 80)}`, excerpt: p.slice(0, 600), url: q.url });
    }
  }
  if (q.resolutionCriteria) {
    chunks.push({ title: 'Resolution criteria', excerpt: q.resolutionCriteria.slice(0, 600), url: q.url });
  }
  // Need ≥4 cards — pad with thin slices rather than skip.
  while (chunks.length < 4) chunks.push({ title: 'Question text', excerpt: q.question, url: q.url });
  return chunks.slice(0, 10).map((c, i) => ({
    id: `bt-${q.id}-${i}`,
    title: c.title,
    excerpt: c.excerpt,
    qualityScore: 60,
    relevance: 1,
    provider: q.source,
    domain: c.url ? new URL(c.url).hostname : q.source,
  }));
}

export async function forecast(q: BankQuestion): Promise<{ probability: number; costUsd: number; searches: number; reasoning?: string }> {
  const uncertainties: UncertainLink[] = [{ linkId: 0, claim: q.question }];
  const result = await runAgenticForecasters({
    question: q.question,
    questionSpec: {
      resolvable: true,
      resolution: q.resolutionCriteria || q.question,
      metric: 'binary resolution', dataSource: q.source, threshold: 'resolves 1/0',
      horizon: q.resolutionDate,
    } as any,
    uncertainties,
    cards: cardsFrom(q),
    horizon: q.resolutionDate,
    runId: `backtest-${q.id}`,
  });
  const p = result.questionForecast?.probability;
  if (p == null) throw new Error(`no question forecast (${result.skipped ?? 'empty'})`);
  return {
    probability: p,
    costUsd: result.costUsd,
    searches: 0,
    reasoning: `votes=${result.validVotes} families=${result.familiesUsed.join('/')}`,
  };
}
