/**
 * integrity-v1 evaluation — runs the production verification chain (reranker,
 * NLI, MiniCheck) over the double-labeled citation set and reports:
 *   - recall on HORS_SUJET + NON_SOUTENUE (chain must REJECT them; target ≥95%, Wilson bound)
 *   - false-rejection rate on PERTINENTE (chain must keep them)
 *   - per-component breakdown so a weak link is visible
 * Also exports the 50-pair blind audit sample (30 agreements / 20 disagreements)
 * for human review — data/calibration/integrity-v1-audit.jsonl.
 *
 * Usage: npx tsx --env-file=.env.local scripts/eval-integrity-v1.mts [--sample N]
 * Resumable: chain verdicts are appended to integrity-v1-chain.jsonl.
 */
import fs from 'fs';

const AUDIT_PATH = 'data/calibration/integrity-v1-audit.jsonl';
const CHAIN_PATH = 'data/calibration/integrity-v1-chain.jsonl';
const REPORT_PATH = 'data/calibration/integrity-v1-report.json';

interface CitRow { pubId: string; ref: string; citingSentence: string; passage: string; sourceTitle: string; pubTitle: string; top3Passages?: Array<{ text: string; overlapScore: number }> }
interface LabelRow { key: string; verdict: string | null }

function keyOf(r: CitRow): string {
  return r.pubId + '#' + r.ref + '#' + r.citingSentence.slice(0, 40);
}
function loadJsonl<T>(path: string): T[] {
  if (!fs.existsSync(path)) return [];
  return fs.readFileSync(path, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
}

/** Wilson score interval, 95%. */
function wilson(k: number, n: number): { center: number; lo: number; hi: number } {
  if (n === 0) return { center: 0, lo: 0, hi: 0 };
  const z = 1.96, p = k / n;
  const denom = 1 + z * z / n;
  const center = (p + z * z / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / denom;
  return { center, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

async function main() {
  // fail-closed startup (permanent rule): every verifier in the chain must
  // answer its probe — a degraded bench measures nothing. NOMOSX_MINICHECK=1
  // is required for the bench, so it is probed too.
  if (!process.env.NOMOSX_MINICHECK) process.env.NOMOSX_MINICHECK = '1';
  const { probeVerifierCapabilities } = await import('../lib/agent/capability-matrix');
  const verdict = await probeVerifierCapabilities();
  console.log(`verifier probes: ${verdict.probes.map(p => `${p.verifier}=${p.ok ? 'ok' : 'FAIL'}`).join(' ')}`);
  if (!verdict.ok) {
    console.error(`ABORT — ${verdict.reason}`);
    process.exit(1);
  }

  // evaluation runs on the stratified 600-citation sample, not the full extraction
  const citations = loadJsonl<CitRow>('data/calibration/integrity-v1-sample600.jsonl');
  const glm = new Map(loadJsonl<LabelRow>('data/calibration/integrity-v1-labels-glm.jsonl').map(r => [r.key, r.verdict]));
  // second labeler: MiniMax M3.1 Flash via NIM — nemotron/OpenRouter was
  // upstream-saturated (2/584 in hours), fallback pre-authorized by the user
  const nemo = new Map(loadJsonl<LabelRow>('data/calibration/integrity-v1-labels-minimax.jsonl').map(r => [r.key, r.verdict]));

  const agreements: Array<CitRow & { truth: string }> = [];
  const disagreements: Array<CitRow & { glm: string; nemotron: string }> = [];
  let unlabeled = 0;
  for (const c of citations) {
    const k = keyOf(c);
    const g = glm.get(k), n = nemo.get(k);
    if (!g || !n) { unlabeled++; continue; }
    if (g === n) agreements.push({ ...c, truth: g });
    else disagreements.push({ ...c, glm: g, nemotron: n });
  }
  const labeled = agreements.length + disagreements.length;
  console.log(`labeled: ${labeled}/${citations.length} (${unlabeled} pending) | agreements: ${agreements.length} | disagreements: ${disagreements.length} (${(disagreements.length / Math.max(1, labeled) * 100).toFixed(1)}%)`);

  // ── audit export: 30 agreements + 20 disagreements, random but seeded ──
  if (!fs.existsSync(AUDIT_PATH) && labeled > 100) {
    const seededShuffle = <T,>(arr: T[], seed: number): T[] => {
      const a = [...arr];
      let s = seed;
      for (let i = a.length - 1; i > 0; i--) {
        s = (s * 1103515245 + 12345) % 2147483648;
        const j = s % (i + 1);
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    };
    const auditRows = [
      ...seededShuffle(agreements, 42).slice(0, 30).map(r => ({ kind: 'agreement', truth: r.truth, citingSentence: r.citingSentence, passage: r.passage, glm: r.truth, secondLabel: r.truth, pubTitle: r.pubTitle, sourceTitle: r.sourceTitle })),
      ...seededShuffle(disagreements, 43).slice(0, 20).map(r => ({ kind: 'disagreement', truth: null, citingSentence: r.citingSentence, passage: r.passage, glm: r.glm, secondLabel: r.nemotron, pubTitle: r.pubTitle, sourceTitle: r.sourceTitle })),
    ];
    const out = fs.createWriteStream(AUDIT_PATH);
    for (const r of auditRows) out.write(JSON.stringify(r) + '\n');
    out.end();
    console.log(`audit sample exported: ${auditRows.length} rows → ${AUDIT_PATH}`);
  }

  if (agreements.length < 50) {
    console.log('not enough agreements yet — rerun when labeling completes');
    return;
  }

  // ── chain evaluation on agreements ──
  const { rerankPairs } = await import('../lib/agent/reranker');
  const { classifyNLI } = await import('../lib/agent/nli-engine');
  const { minicheckEnabled, minicheckCheck } = await import('../lib/quant/minicheck-client');
  const mcOn = minicheckEnabled();
  console.log(`chain components: reranker + NLI (local)${mcOn ? ' + MiniCheck' : ' — MiniCheck DISABLED (set quant service)'}`);

  const doneKeys = new Set(loadJsonl<any>(CHAIN_PATH).map(r => r.key));
  const out = fs.createWriteStream(CHAIN_PATH, { flags: 'a' });
  const todo = agreements.filter(r => !doneKeys.has(keyOf(r)));
  console.log(`chain verdicts to compute: ${todo.length} (${doneKeys.size} done)`);

  const BATCH = 20;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    for (const row of batch) {
      const k = keyOf(row);
      const verdict: any = { key: k, truth: row.truth };
      try {
        const rr = await rerankPairs(row.citingSentence, [row.passage]);
        verdict.rerankerScore = rr?.scores?.[0] ?? null;
      } catch { verdict.rerankerScore = null; }
      // passage-level spec: NLI against EACH of the top-3 passages — the
      // citation is unsupported only if NONE of the three entails the claim
      const passages = (row.top3Passages?.length ? row.top3Passages.map(p => p.text) : [row.passage]).slice(0, 3);
      verdict.nliTop3 = [];
      for (const p of passages) {
        try {
          const nli = await classifyNLI(row.citingSentence.slice(0, 1000), p);
          // full verdict+confidence+source — the production verdict mapping
          // needs all three (fallback sources never count as support)
          verdict.nliTop3.push({ verdict: nli.verdict, confidence: nli.confidence, source: nli.source });
        } catch { verdict.nliTop3.push(null); }
      }
      verdict.nli = verdict.nliTop3[0]?.verdict ?? null; // legacy field = best passage
      verdict.passage = undefined; // never persist payloads in the verdict file
      out.write(JSON.stringify(verdict) + '\n');
    }
    if ((i / BATCH) % 5 === 0) console.log(`chain: ${Math.min(i + BATCH, todo.length)}/${todo.length}`);
  }

  // MiniCheck in batches of 6 pairs (production sizing)
  if (mcOn) {
    const chainRows = loadJsonl<any>(CHAIN_PATH);
    const needMc = chainRows.filter(r => r.minicheck === undefined && todo.some(t => keyOf(t) === r.key) || (r.minicheck === undefined));
    console.log(`minicheck pairs: ${needMc.length}`);
    // re-read citations for payloads
    const byKey = new Map(agreements.map(r => [keyOf(r), r]));
    // rewrite chain file with minicheck verdicts merged at the end — simpler: separate file
    const MC_PATH = 'data/calibration/integrity-v1-chain-minicheck.jsonl';
    const mcDone = new Set(loadJsonl<any>(MC_PATH).map(r => r.key));
    const mcOut = fs.createWriteStream(MC_PATH, { flags: 'a' });
    const mcTodo = chainRows.filter(r => byKey.has(r.key) && !mcDone.has(r.key));
    for (let i = 0; i < mcTodo.length; i += 6) {
      const batch = mcTodo.slice(i, i + 6);
      const pairs = batch.map(r => ({ claim: byKey.get(r.key)!.citingSentence.slice(0, 1000), document: byKey.get(r.key)!.passage }));
      try {
        const mc = await minicheckCheck(pairs);
        if (mc) {
          batch.forEach((r, j) => mcOut.write(JSON.stringify({ key: r.key, minicheck: mc.results[j]?.label ?? null }) + '\n'));
        }
      } catch { /* service down — leave pending */ }
      if ((i / 6) % 20 === 0) console.log(`minicheck: ${i}/${mcTodo.length}`);
    }
    mcOut.end();
  }
  out.end();

  // ── scoring ──
  const chainRows = loadJsonl<any>(CHAIN_PATH);
  const mcRows = new Map(loadJsonl<any>('data/calibration/integrity-v1-chain-minicheck.jsonl').map(r => [r.key, r.minicheck]));
  // production functions, not reimplementation: same conformal threshold as
  // the topical guard, same verdict mapping as claim-grounding
  const { activeRerankThreshold } = await import('../lib/agent/conformal');
  const { nliToGroundingVerdict } = await import('../lib/agent/nli-engine');
  const RERANK_REJECT_BELOW = activeRerankThreshold().threshold;
  console.log(`chain config: conformal reranker threshold ${RERANK_REJECT_BELOW.toFixed(3)} + production nliToGroundingVerdict`);

  const scored = chainRows.filter(r => r.nli != null || (r.nliTop3 ?? []).some((v: any) => v != null)).map(r => {
    const mc = mcRows.get(r.key);
    const rerankerRejects = r.rerankerScore != null && r.rerankerScore < RERANK_REJECT_BELOW;
    // passage-level spec: unsupported only if NONE of the top-3 entails
    const top3: any[] = r.nliTop3 ?? (r.nli != null ? [{ verdict: r.nli, confidence: 0.5, source: 'local-nli' }] : []);
    // production mapping verbatim: unsupported unless some passage reaches
    // supported/partial through the real verdict function
    const groundingVerdicts = top3.filter(v => v != null).map(v => typeof v === 'object'
      ? nliToGroundingVerdict({ verdict: v.verdict, confidence: v.confidence, scores: { entailment: 0, neutral: 0, contradiction: 0 }, source: v.source ?? 'local-nli' } as any)
      : 'unsupported');
    const nliRejects = top3.length > 0 && !groundingVerdicts.some(v => v === 'supported' || v === 'partial');
    const mcRejects = mc != null && mc !== 'supported';
    return {
      truth: r.truth,
      rejected: rerankerRejects || nliRejects || (mc != null ? mcRejects : false),
      rerankerRejects, nliRejects, mcRejects, hasMc: mc != null,
    };
  });

  // ── two separate metrics per spec ──
  // PRIMARY: hors-sujet at SOURCE level — the chain must reject off-topic sources
  const horsSujet = scored.filter(s => s.truth === 'HORS_SUJET');
  const hsCaught = horsSujet.filter(s => s.rejected).length;
  const hsW = wilson(hsCaught, horsSujet.length);
  // SECONDARY: non-soutenue at PASSAGE level (top-3 logic already applied above)
  const nonSoutenue = scored.filter(s => s.truth === 'NON_SOUTENUE');
  const nsCaught = nonSoutenue.filter(s => s.rejected).length;
  const nsW = wilson(nsCaught, nonSoutenue.length);
  const positives = scored.filter(s => s.truth === 'PERTINENTE');
  const falseReject = positives.filter(s => s.rejected).length;
  const frW = wilson(falseReject, positives.length);

  // defect accounting: citations whose source could not be resolved at all —
  // the production chain must FLAG these, they never reach this bench
  const extStats = fs.existsSync('data/calibration/integrity-v1-extraction-stats.json')
    ? JSON.parse(fs.readFileSync('data/calibration/integrity-v1-extraction-stats.json', 'utf8'))
    : null;

  const report = {
    generatedAt: new Date().toISOString(),
    sample: citations.length,
    labeled, agreements: agreements.length, disagreements: disagreements.length,
    disagreementRate: disagreements.length / Math.max(1, labeled),
    secondLabeler: 'minimaxai/minimax-m3.1-flash (NIM) — nemotron upstream-saturated, pre-authorized fallback',
    truthDistribution: {
      pertinente: positives.length,
      horsSujet: horsSujet.length,
      nonSoutenue: nonSoutenue.length,
    },
    unresolvedDefects: extStats ? {
      totalCitations: extStats.citations,
      noBiblioRef: extStats.noBiblioRef, noSourceMatch: extStats.noSourceMatch,
      defectCount: extStats.noBiblioRef + extStats.noSourceMatch,
      defectRate: (extStats.noBiblioRef + extStats.noSourceMatch) / Math.max(1, extStats.citations),
      note: 'the chain must flag these as unresolvable — they never reach the semantic bench',
    } : null,
    primary_sourceLevel_horsSujet: { caught: hsCaught, total: horsSujet.length, rate: hsCaught / Math.max(1, horsSujet.length), wilson: hsW, target: 0.95, pass: hsW.lo >= 0.95 },
    secondary_passageLevel_nonSoutenue: { caught: nsCaught, total: nonSoutenue.length, rate: nsCaught / Math.max(1, nonSoutenue.length), wilson: nsW, scope: 'contre résumés uniquement (SourceChunk vide) — passages derived from abstracts, not full texts' },
    falseRejectionRate: { rejected: falseReject, total: positives.length, rate: falseReject / Math.max(1, positives.length), wilson: frW },
    perComponent: {
      rerankerCaught: horsSujet.filter(s => s.rerankerRejects).length,
      nliCaught: nonSoutenue.filter(s => s.nliRejects).length,
      minicheckCaught: nonSoutenue.filter(s => s.mcRejects).length,
      minicheckCoverage: scored.filter(s => s.hasMc).length,
    },
  };
  fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
  console.log('\n══ INTEGRITY-V1 REPORT ══');
  const p = report.primary_sourceLevel_horsSujet;
  console.log(`PRIMARY (source-level hors-sujet): ${p.caught}/${p.total} = ${(p.rate * 100).toFixed(1)}% [Wilson lo ${(hsW.lo * 100).toFixed(1)}%] — target ≥95%: ${p.pass ? 'PASS' : 'FAIL'}`);
  const s = report.secondary_passageLevel_nonSoutenue;
  console.log(`SECONDARY (passage-level non-soutenue, top-3 — contre résumés uniquement, SourceChunk vide): ${s.caught}/${s.total} = ${(s.rate * 100).toFixed(1)}%`);
  console.log(`false rejection on relevant: ${falseReject}/${positives.length} = ${(report.falseRejectionRate.rate * 100).toFixed(1)}%`);
  if (report.unresolvedDefects) console.log(`unresolved-source defects: ${report.unresolvedDefects.defectCount}/${report.unresolvedDefects.totalCitations} = ${(report.unresolvedDefects.defectRate * 100).toFixed(1)}% (flagged separately)`);
  console.log(`disagreement rate: ${(report.disagreementRate * 100).toFixed(1)}% (excluded from truth)`);
}

main().catch(e => { console.error('ERR:', e); process.exit(1); });
