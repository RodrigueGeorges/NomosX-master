/** Jury v15 (point 6): per-criterion spaced retry. A timeout/abort retries
 *  ONLY the missing criterion, spaced out — never the whole jury. May run
 *  for hours by design. Seats vote serially (measured contention on the
 *  freepool hosts). Quorum is unanimity-at-2 per aggregateJury.
 *  Usage: node --import tsx scripts/jury-v15.mts [notePath]
 */
import { writeFileSync, readFileSync, existsSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

const notePath = process.argv[2] ?? 'scripts/v15-note-draft.md';
const OUT = 'scripts/v15-jury-report.json';
const PARTIAL = 'scripts/v15-jury-partial.json';

async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const bcj = await imp('../lib/agent/binary-criteria-judge');
const { judgeOneCriterion, preflightJuryAvailability, aggregateJury, DEFAULT_JURY_SEATS, CRITERIA_LABELS, htmlToProse, seatFamily } = bcj;

const note = readFileSync(notePath, 'utf8');
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? frozen.frozenContext?.question ?? 'Saudi-Israel normalization';
const prose = htmlToProse(note);
const criteriaIds = Object.keys(CRITERIA_LABELS);
const t0 = Date.now();

console.log('── preflight ──');
const pre = await preflightJuryAvailability();
for (const s of pre.seats) console.log(`  ${s.label}: ${s.ok ? 'OK' : 'DEAD'} ${s.latencyMs}ms${s.usedFallback ? ' (fallback)' : ''}${s.error ? ' — ' + s.error.slice(0, 80) : ''}`);
if (!pre.launchable) {
  writeFileSync(OUT, { preflight: pre, aborted: true, reason: 'fewer than 2 independent families' }, null, 1);
  console.log('JURY NOT LAUNCHABLE');
  process.exit(0);
}

// seat config: use fallback when the probe needed it
const liveSeats = pre.seats.filter(s => s.ok).map(s => {
  const cfg = DEFAULT_JURY_SEATS.find((x: any) => x.label === s.label);
  return {
    ...cfg,
    useFallback: !!s.usedFallback,
    input: {
      html: note, question, producerFamily: 'glm', runId: 'v15-chain',
      provider: cfg.provider,
      ...(s.usedFallback && cfg.fallbackEndpoint ? { forceEndpoint: cfg.fallbackEndpoint } : cfg.forceEndpoint ? { forceEndpoint: cfg.forceEndpoint } : {}),
      ...(s.usedFallback && cfg.fallbackModel ? { forceModel: cfg.fallbackModel } : cfg.forceModel ? { forceModel: cfg.forceModel } : {}),
      ...(cfg.disableThinking ? { disableThinking: true } : {}),
    },
  };
});

// votes[seatLabel][criterionId] = judgment | undefined (unvoted/errored)
const votes: Record<string, Record<string, any>> = existsSync(PARTIAL) ? JSON.parse(readFileSync(PARTIAL, 'utf8')) : {};
for (const s of liveSeats) if (!votes[s.label]) votes[s.label] = {};
function savePartial() { writeFileSync(PARTIAL, JSON.stringify(votes, null, 1)); }

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function voteOne(seat: any, criterionId: string): Promise<any> {
  const j = await judgeOneCriterion(criterionId, seat.input, prose, '');
  return j;
}

console.log('── initial vote pass (serial) ──');
for (const seat of liveSeats) {
  for (const cid of criteriaIds) {
    if (votes[seat.label][cid] && !votes[seat.label][cid].errored) continue;
    const j = await voteOne(seat, cid);
    if (!j.errored) votes[seat.label][cid] = j;
    else console.log(`  ${seat.label}/${cid}: errored — will retry spaced`);
    savePartial();
    console.log(`  ${seat.label}/${cid}: ${j.errored ? 'ERR' : j.passed ? 'YES' : 'NO'} (${((Date.now() - t0) / 60000).toFixed(1)}min)`);
  }
}

// per-criterion spaced retry: only the missing (seat, criterion) pairs
function quorumMissing(): Array<{ cid: string; seats: any[] }> {
  const missing: Array<{ cid: string; seats: any[] }> = [];
  for (const cid of criteriaIds) {
    const validCount = liveSeats.filter(s => votes[s.label][cid] && !votes[s.label][cid].errored).length;
    if (validCount < 2) {
      const need = liveSeats.filter(s => !votes[s.label][cid] || votes[s.label][cid].errored);
      if (need.length) missing.push({ cid, seats: need });
    }
  }
  return missing;
}

const MAX_ROUNDS = 8;
for (let round = 1; round <= MAX_ROUNDS; round++) {
  const missing = quorumMissing();
  if (!missing.length) break;
  console.log(`── retry round ${round}: ${missing.length} criteria below quorum — spaced retries ──`);
  for (const m of missing) {
    for (const seat of m.seats) {
      await sleep(20_000); // spaced — never a burst
      const j = await voteOne(seat, m.cid);
      if (!j.errored) {
        votes[seat.label][m.cid] = j;
        console.log(`  retry ${seat.label}/${m.cid}: ${j.passed ? 'YES' : 'NO'} — recovered`);
      } else {
        console.log(`  retry ${seat.label}/${m.cid}: still errored`);
      }
      savePartial();
    }
  }
  if (quorumMissing().length) await sleep(60_000); // inter-round spacing
}

// aggregate: shape members like judgeBinaryCriteria results
const members = liveSeats.map(seat => {
  const crits = Object.values(votes[seat.label]).filter((c: any) => c && !c.errored).map((c: any) => ({ id: c.id, label: c.label, passed: c.passed, reason: c.reason }));
  const first = crits[0];
  return {
    criteria: crits,
    passedCount: crits.filter((c: any) => c.passed).length,
    total: criteriaIds.length,
    allPassed: crits.length === criteriaIds.length && crits.every((c: any) => c.passed),
    costUsd: 0,
    judgeFamily: seatFamily(seat),
    judgeProvider: seat.label + (seat.useFallback ? '+fallback' : ''),
    error: crits.length === 0 ? 'all criterion calls errored' : undefined,
  };
});
const verdict = aggregateJury(members as any);
const report = {
  preflight: { independentFamilies: pre.independentFamilies, launchable: pre.launchable },
  jury: {
    wallMinutes: +((Date.now() - t0) / 60000).toFixed(1),
    passedCount: verdict.passedCount, total: verdict.total, allPassed: verdict.allPassed,
    error: verdict.error ?? null,
    criteria: verdict.criteria,
    members: members.map(m => ({ seat: m.judgeProvider, family: m.judgeFamily, validVotes: m.criteria.length, passed: m.passedCount })),
  },
};
writeFileSync(OUT, JSON.stringify(report, null, 1));
console.log(`\njury: ${verdict.passedCount}/${verdict.total} — ${report.jury.wallMinutes}min — ${verdict.error ?? 'statued'}`);
for (const m of report.jury.members) console.log(`  ${m.seat}: ${m.validVotes}/8 valid, ${m.passed} passed`);
process.exit(0);
