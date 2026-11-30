/**
 * v2 §6 — dispatcher bridge. Runs one radar subject through the v2 engine
 * and persists the same artifacts the release path expects: a pipelineRun
 * row (stats in steps, like v1), a Prediction row (the registered
 * forecast — Brier signal accrues at resolution), and on publish verdict a
 * ThinkTankPublication row.
 *
 * Enabled per-subject by the dispatcher via NOMOSX_V2_SUBJECTS=n.
 */

import { prisma } from '../db';
import { runV2 } from './index';

export interface V2SubjectResult {
  status: 'published' | 'held' | 'failed';
  trustScore: number;
  qualityScore: number;
  wordCount: number;
  costUsd: number;
  durationMs: number;
  publicationId?: string;
  error?: string;
}

function toHtml(md: string): string {
  return md.split(/\n{2,}/).map(block => {
    const t = block.trim();
    if (t.startsWith('# ')) return `<h1>${t.slice(2)}</h1>`;
    if (t.startsWith('## ')) return `<h2>${t.slice(3)}</h2>`;
    if (t.startsWith('### ')) return `<h3>${t.slice(4)}</h3>`;
    if (/^[-*] /m.test(t)) return `<ul>${t.split('\n').map(l => `<li>${l.replace(/^[-*] /, '')}</li>`).join('')}</ul>`;
    return `<p>${t}</p>`;
  }).join('\n');
}

export async function runV2Subject(item: {
  question: string;
  forecastQuestion?: string;
  verticalId?: string;
  verticalSlug?: string;
  signalId?: string;
  domain?: string;
}, runId: string): Promise<V2SubjectResult> {
  const started = Date.now();
  try {
    // §1 — question verified by a non-planner family before any research
    // spend; a rejected question returns early and the dispatcher moves to
    // the next radar candidate.
    const { verifyQuestion } = await import('./question');
    const vq = await verifyQuestion(item.forecastQuestion?.trim() || item.question);
    if (!vq.ok) {
      await prisma.pipelineRun.create({
        data: {
          id: runId, question: item.question, status: 'FAILED',
          error: `v2 question rejected: ${vq.reasons.join('; ').slice(0, 300)}`,
          steps: { engine: 'v2', stage: 'question', reasons: vq.reasons },
        },
      }).catch(() => {});
      return { status: 'failed', trustScore: 0, qualityScore: 0, wordCount: 0, costUsd: vq.costUsd, durationMs: Date.now() - started, error: `question rejected: ${vq.reasons.join('; ')}` };
    }
    const question = (vq.refined ?? item.forecastQuestion?.trim() ?? item.question).trim();
    const r = await runV2(question, { runId });
    const probability = r.probability;
    const pct = Math.round(probability * 100);

    const sourceIds = r.dossier.sources.map((_, i) => `v2-${i}`);
    const verifyPassed = r.verdict === 'publish';
    const trustScore = verifyPassed ? Math.min(85, 55 + Math.round(aggScore(r))) : 40;

    await prisma.pipelineRun.create({
      data: {
        id: runId,
        question: item.question,
        format: 'publication',
        status: verifyPassed ? 'COMPLETED' : 'FAILED',
        totalCostUsd: r.totalCostUsd,
        durationMs: r.durationMs,
        finishedAt: new Date(),
        sourcesFound: r.dossier.sources.length,
        sourcesUsed: r.note?.citedSources.length ?? 0,
        trustScore,
        qualityScore: 70,
        error: verifyPassed ? null : (r.verify?.reasons.join('; ') || 'v2 verify: held'),
        steps: {
          engine: 'v2',
          forecastQuestion: question,
          probability,
          spread: r.aggregate.spread,
          supervisorUsed: r.aggregate.supervisorUsed,
          gaps: r.dossier.gaps,
          verifyReasons: r.verify?.reasons ?? [],
          durationMs: r.durationMs,
          totalCostUsd: r.totalCostUsd,
        },
      },
    });

    // Registry — the Brier signal.
    await prisma.prediction.create({
      data: {
        claim: question,
        horizon: question.match(/\b(20\d{2})\b/)?.[1] ?? String(new Date().getFullYear() + 1),
        probability,
        confidence: probability >= 0.7 || probability <= 0.3 ? 'SUPPORTED' : 'EMERGING',
        resolutionCriteria: `Resolves as stated: ${question}`,
        whatWouldFalsify: 'Outcome contrary to the stated resolution criteria.',
        sourceRefs: r.note?.citedSources ?? [],
        status: 'OPEN',
        kind: 'sentinel',
        domain: item.domain ?? null,
      },
    }).catch(e => console.warn('[v2] prediction registry write failed:', e));

    let publicationId: string | undefined;
    if (verifyPassed && r.note) {
      // verticalId is a hard FK — 'general' does not exist in prod. Resolve
      // the item's vertical, else the domain slug, else any existing one.
      const verticalId = item.verticalId
        ?? (await prisma.vertical.findFirst({ where: item.domain ? { slug: item.domain } : {}, select: { id: true } }).then(v => v?.id))
        ?? (await prisma.vertical.findFirst({ select: { id: true } }).then(v => v?.id));
      if (!verticalId) throw new Error('v2: no vertical available for publication');
      const pub = await prisma.thinkTankPublication.create({
        data: {
          verticalId,
          signalId: item.signalId ?? null,
          type: 'POLICY_NOTE',
          title: r.note.title.slice(0, 200),
          html: toHtml(r.note.markdown),
          wordCount: r.note.wordCount,
          trustScore,
          qualityScore: 70,
          citationCoverage: r.note.citedSources.length / Math.max(1, r.dossier.sources.length),
          sourceIds,
          status: 'PUBLISHED',
          publishedAt: new Date(),
          criticalLoopResult: JSON.parse(JSON.stringify({ engine: 'v2', forecastQuestion: question, probability, spread: r.aggregate.spread, verify: r.verify })),
        },
      });
      publicationId = pub.id;
    }

    return {
      status: verifyPassed ? 'published' : 'held',
      trustScore,
      qualityScore: 70,
      wordCount: r.note?.wordCount ?? 0,
      costUsd: r.totalCostUsd,
      durationMs: r.durationMs,
      publicationId,
    };
  } catch (err) {
    await prisma.pipelineRun.create({
      data: {
        id: runId, question: item.question, status: 'FAILED',
        error: `v2: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`,
        steps: { engine: 'v2' },
      },
    }).catch(() => {});
    return { status: 'failed', trustScore: 0, qualityScore: 0, wordCount: 0, costUsd: 0, durationMs: Date.now() - started, error: String(err) };
  }
}

/** Member agreement → a bounded trust bump (consensus is weak evidence). */
function aggScore(r: Awaited<ReturnType<typeof runV2>>): number {
  return Math.max(0, 30 - Math.round(r.aggregate.spread * 100));
}
