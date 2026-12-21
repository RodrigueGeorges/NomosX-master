/**
 * MiniCheck post-draft verification driver — the SEPARATE step (directive
 * 2026-12-21). Launched by the pipeline right after the recovery snapshot,
 * as a detached process with its own 2h budget. Loads the freshest draft
 * html for the pipeline run, verifies every cited published claim against
 * its source document, and writes stats.minicheckPublished back onto the
 * pipelineRun row. The publication gate fails closed until that record is
 * complete — an unverified artifact stays `held`, never publishes.
 *
 * Usage: npx tsx --env-file=.env.local scripts/minicheck-verify.ts --pipeline-run <id>
 */

async function main() {
  const args = process.argv.slice(2);
  const prIdx = args.indexOf('--pipeline-run');
  const pipelineRunId = prIdx >= 0 ? args[prIdx + 1] : null;
  if (!pipelineRunId) {
    console.error('usage: minicheck-verify.ts --pipeline-run <id>');
    process.exit(1);
  }
  const label = '[minicheck-verify]';
  console.log(`${label} starting for pipelineRun ${pipelineRunId} — budget ${Math.round(Number(process.env.NOMOSX_MINICHECK_BUDGET_MS ?? 2 * 60 * 60 * 1000) / 60000)}min`);

  const { prisma } = await import('../lib/db');
  const run = await prisma.pipelineRun.findUnique({ where: { id: pipelineRunId } });
  if (!run) { console.error(`${label} pipelineRun ${pipelineRunId} not found`); process.exit(1); }
  const stats = (run.steps ?? {}) as Record<string, any>;

  // Freshest draft: the pipeline keeps writing after the snapshot (prose
  // cleanup, persistence tail) — measuring at start time picks up whatever
  // is newest. Prefer the brief row's html (updated in place), fall back to
  // frozenContext readings for documents.
  const brief = await prisma.brief.findFirst({
    where: { pipelineRunId },
    orderBy: { createdAt: 'desc' },
  });
  if (!brief?.html) { console.error(`${label} no brief html for ${pipelineRunId} — nothing to verify`); process.exit(1); }

  // Source ordering: the brief.sources array IS the [SRC-N] ordering the
  // artifact cites against. Enrich with readings when the frozen context
  // carried them (record-mode runs).
  const fc = stats.frozenContext ?? {};
  const sourceIds: string[] = (brief.sources as string[])?.length ? brief.sources as string[] : (fc.topSourceIds ?? []);
  const rows = await prisma.source.findMany({ where: { id: { in: sourceIds } } });
  const byId = new Map(rows.map(r => [r.id, r]));
  const topSources = sourceIds.map(id => byId.get(id) ?? { id, title: '', abstract: '', qualityScore: 50, provider: String(id).split(':')[0] });
  const readings = fc.readings ?? [];

  process.env.NOMOSX_MINICHECK = '1';
  const { runMinicheckVerification } = await import('../lib/agent/minicheck-verification');
  const result = await runMinicheckVerification({
    html: brief.html,
    topSources,
    readings,
    label,
  });
  if (!result) { console.error(`${label} verifier not enabled/configured — no record written`); process.exit(1); }

  // Read-modify-write the steps JSON at write time — the persistence tail
  // may still be finishing its own writes; re-read to avoid clobbering.
  const fresh = await prisma.pipelineRun.findUnique({ where: { id: pipelineRunId } });
  const freshSteps = ((fresh?.steps ?? {}) as Record<string, any>);
  freshSteps.minicheckPublished = result;
  await prisma.pipelineRun.update({
    where: { id: pipelineRunId },
    data: { steps: freshSteps as any },
  });
  console.log(`${label} DONE — minicheckPublished persisted on ${pipelineRunId}: ${result.checked}/${result.pairsOffered} pairs, ${Math.round(result.unsupportedRatio * 100)}% unsupported, coverage ${result.coverageComplete ? 'COMPLETE' : 'INCOMPLETE (gate holds)'}`);
  process.exit(0);
}

main().catch(e => { console.error('[minicheck-verify] fatal:', e); process.exit(1); });
