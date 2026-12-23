/**
 * Bench v2 measurement of the three-control verifier (user arbitration):
 *   a) extract presence in source (normalized)
 *   b) deterministic entity check vs extract + context sentence
 *   c) MiniCheck claim-vs-extract
 * Accepted iff all three pass. Unjudged = rejected.
 * Target remains informative: the user keeps MiniCheck + threshold unchanged,
 * this run measures the COMPOSED verifier on the corrected bench.
 */
import { writeFileSync, readFileSync } from 'node:fs';

const bench = JSON.parse(readFileSync('scripts/verifier-bench-v2.json', 'utf8'));
const pairs: any[] = [...bench.gold, ...bench.altered];
console.log('bench v2: ' + pairs.length + ' pairs');

// ── source texts + context sentences ──
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
const { extractPresentInSource, deterministicEntityCheck } = await import('../lib/agent/fact-verifier');

const textCache = new Map<number, string>();
async function textFor(srcRef: number): Promise<string> {
  if (textCache.has(srcRef)) return textCache.get(srcRef)!;
  const srcId = topSourceIds[srcRef - 1];
  const chunked = await fullTextFromChunks(srcId).catch(() => null);
  const reading = (frozen.frozenContext.readings ?? []).find((r: any) => r.sourceId === srcId);
  const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
  textCache.set(srcRef, text);
  return text;
}

/** The sentence preceding the extract in the source — the user spec says
 *  entities may live in "l'extrait ou sa phrase de contexte". */
function contextSentenceOf(sourceText: string, extract: string): string {
  const probe = extract.slice(0, 60).replace(/[’‘]/g, "'");
  const normSrc = sourceText.replace(/[’‘]/g, "'");
  const idx = normSrc.indexOf(probe);
  if (idx <= 0) return '';
  const before = normSrc.slice(Math.max(0, idx - 600), idx);
  const sentences = before.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 10);
  const prev = sentences[sentences.length - 1] ?? '';
  const after = normSrc.slice(idx, idx + 700).split(/(?<=[.!?])\s+/).slice(1, 2)[0] ?? '';
  return (prev + ' ' + after).trim();
}

console.log('loading texts…');
const rows: any[] = [];
for (const p of pairs) {
  const text = await textFor(p.srcRef);
  rows.push({ ...p, sourceText: text, context: contextSentenceOf(text, p.extract) });
}
console.log('texts loaded');

// ── deterministic controls first (free) ──
for (const r of rows) {
  r.extractPresent = extractPresentInSource(r.extract, r.sourceText);
  const ec = deterministicEntityCheck(r.claim, r.extract, r.context);
  r.entityPass = ec.pass;
  r.entityMissing = ec.missing;
}
const epStats = {
  presentTrue: rows.filter(r => r.extractPresent).length,
  total: rows.length,
  entityTruePass: rows.filter(r => r.gold === 'true' && r.kind === 'gold' && r.entityPass).length,
  trueTotal: rows.filter(r => r.gold === 'true' && r.kind === 'gold').length,
};
console.log('extract presence:', epStats.presentTrue + '/' + epStats.total, '| entity pass on trues:', epStats.entityTruePass + '/' + epStats.trueTotal);
writeFileSync('scripts/bench-v2-det.json', JSON.stringify(rows.map(r => ({ id: r.id, extractPresent: r.extractPresent, entityPass: r.entityPass, entityMissing: r.entityMissing })), null, 1));

// ── MiniCheck batched with halving retry, index-keeping ──
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
const mcResults: Array<any> = rows.map(() => ({ verdict: null, p_yes: null }));
async function mcSlice(idxs: number[]): Promise<void> {
  const mc = await minicheckCheck(idxs.map(i => ({ claim: rows[i].claim, document: rows[i].extract.slice(0, 1000) })));
  if (mc?.results && mc.results.length >= idxs.length) {
    idxs.forEach((pi, k) => { mcResults[pi] = { verdict: mc.results[k]?.label ?? null, p_yes: pYes(mc.results[k]) }; });
    return;
  }
  if (idxs.length === 1) return;
  const mid = Math.ceil(idxs.length / 2);
  await mcSlice(idxs.slice(0, mid));
  await mcSlice(idxs.slice(mid));
}
console.log('── MiniCheck pass ──');
for (let b = 0; b < rows.length; b += 4) {
  await mcSlice([...Array(Math.min(4, rows.length - b)).keys()].map(k => b + k));
  console.log('mc batch ' + (Math.floor(b / 4) + 1) + '/' + Math.ceil(rows.length / 4) + ' — ' + mcResults.filter(r => r.verdict).length + '/' + rows.length);
  writeFileSync('scripts/bench-v2-mc.json', JSON.stringify(mcResults, null, 1));
}

// ── compose final verdicts ──
for (let i = 0; i < rows.length; i++) {
  const r = rows[i];
  const mc = mcResults[i];
  const mcYes = mc?.verdict === 'supported';
  let reason = null;
  if (!r.extractPresent) reason = 'extract_absent';
  else if (!r.entityPass) reason = 'entity_mismatch';
  else if (!mc?.verdict) reason = 'unjudged';
  else if (!mcYes) reason = 'minicheck';
  r.accepted = r.extractPresent && r.entityPass && mcYes;
  r.rejectReason = reason;
  r.mc = mc;
}
const trues = rows.filter(r => r.gold === 'true' && r.kind === 'gold');
const falses = rows.filter(r => r.gold === 'false');
const trueAcc = trues.filter(r => r.accepted).length;
const falseRej = falses.filter(r => !r.accepted).length;
const table = {
  threeControl: {
    trueAccepted: trueAcc + '/' + trues.length,
    trueRate: +(trueAcc / trues.length * 100).toFixed(1),
    falseRejected: falseRej + '/' + falses.length,
    falseRate: +(falseRej / falses.length * 100).toFixed(1),
  },
  mcAloneForReference: {
    trueAccepted: trues.filter(r => r.mc?.verdict === 'supported').length + '/' + trues.length,
    falseRejected: falses.filter(r => r.mc?.verdict !== 'supported').length + '/' + falses.length,
  },
};
writeFileSync('scripts/bench-v2-final.json', JSON.stringify({
  table,
  rows: rows.map(r => ({ id: r.id, gold: r.gold, kind: r.kind, mutation: r.mutation ?? null, claim: r.claim.slice(0, 110), accepted: r.accepted, rejectReason: r.rejectReason, extractPresent: r.extractPresent, entityPass: r.entityPass, entityMissing: r.entityMissing, mc: r.mc })),
}, null, 1));
console.log('══ BENCH V2 TABLE ══');
console.log(JSON.stringify(table, null, 1));
console.log('rejected TRUES:');
trues.filter(r => !r.accepted).forEach(r => console.log('  ' + r.id + ' [' + r.rejectReason + ']', r.claim.slice(0, 80), r.entityMissing?.length ? 'missing: ' + r.entityMissing.join(',') : ''));
console.log('accepted FALSES (should be none):');
falses.filter(r => r.accepted).forEach(r => console.log('  ' + r.id + ' ' + (r.mutation ?? ''), r.claim.slice(0, 80)));
process.exit(0);
