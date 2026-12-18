/**
 * v12 validation run — the two v11 subjects, sequential, full telemetry.
 * Usage: npx tsx --env-file=.env.local scripts/v12-run.ts [--subject 1|2]
 *
 * Publication is HELD by env (NOMOSX_HOLD_PUBLICATION=1) — this driver
 * changes nothing to publication behavior. It logs per-subject: models
 * actually served per role (from stats), cost, trust, vetoes, delphi key.
 */
// Heap cap coded IN the driver (user directive 2026-12-18): this machine has
// 7.6GB total RAM and the first v12 attempt died on memory allocation failure.
// If launched without the flag, respawn ourselves with it — process-level
// insurance that does not depend on the launcher remembering.
if (!process.env.NODE_OPTIONS?.includes('max-old-space-size') && !process.argv.includes('--heap-capped')) {
  const { spawn } = await import('child_process');
  const child = spawn(process.execPath, [
    '--max-old-space-size=3072', '--heap-capped',
    ...process.argv.slice(1).filter(a => a !== '--heap-capped'),
  ], { stdio: 'inherit', env: process.env });
  child.on('exit', (code) => process.exit(code ?? 0));
  await new Promise(() => {});
}

import { runInquiryOnly } from '../lib/agent/inquiry-orchestrator';

const SUBJECTS = [
  {
    id: 1,
    question: 'How do asymmetric naval strategies affect regional power dynamics in the Persian Gulf during periods of heightened US-Iran tensions?',
    domain: 'geopolitics',
  },
  {
    id: 2,
    question: 'How does the normalization of relations between Arab states and Israel affect regional security architectures and Palestinian diplomatic positioning?',
    domain: 'geopolitics',
  },
];

async function main() {
  const args = process.argv.slice(2);
  const only = args.includes('--subject') ? Number(args[args.indexOf('--subject') + 1]) : null;
  const hold = process.env.NOMOSX_HOLD_PUBLICATION;
  const moderate = process.env.NOMOSX_ALLOW_MODERATE_PUBLISH;
  console.log(`[v12] HOLD_PUBLICATION=${hold} ALLOW_MODERATE_PUBLISH=${moderate} — publication must stay held`);
  if (hold !== '1') {
    console.error('[v12] ABORT: NOMOSX_HOLD_PUBLICATION is not 1 — refusing to run without the publication hold');
    process.exit(1);
  }

  for (const s of SUBJECTS) {
    if (only && s.id !== only) continue;
    console.log(`\n[v12] ═══ subject ${s.id}: ${s.question.slice(0, 90)}…`);
    const started = Date.now();
    try {
      const result = await runInquiryOnly({
        question: s.question,
        domain: s.domain,
        depth: 'strategic',
      });
      const mins = ((Date.now() - started) / 60000).toFixed(1);
      const stats = (result.stats ?? {}) as Record<string, unknown>;
      const digest = {
        subject: s.id,
        status: result.refusal ? `REFUSED: ${result.refusalReason}` : 'COMPLETED',
        durationMin: Number(mins),
        trustScore: result.trustScore,
        qualityScore: result.qualityScore,
        costUsd: (stats as { costUsd?: number }).costUsd,
        delphi: stats.delphi ?? 'ABSENT',
        juryKeys: Object.keys(stats).filter(k => /jury|judge|finalJudge/i.test(k)),
        gateKeys: Object.keys(stats).filter(k => /gate|veto|integrity/i.test(k)),
      };
      console.log(`[v12] subject ${s.id} digest: ${JSON.stringify(digest, null, 1).slice(0, 1200)}`);
    } catch (err) {
      const mins = ((Date.now() - started) / 60000).toFixed(1);
      console.log(`[v12] subject ${s.id} THREW after ${mins}min: ${(err as Error).message?.slice(0, 300)}`);
    }
  }
  console.log('\n[v12] all subjects done');
}

main().catch(e => { console.error(e); process.exit(1); });
