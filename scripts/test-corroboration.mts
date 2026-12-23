import { readFileSync } from 'fs';
const verified = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
// manually flag SRC-12 + SRC-15 as weak (student-type second-hand papers —
// user classification v13). Test whether their facts corroborate elsewhere.
const WEAK = new Set([12, 15]);
const poolMap = new Map<number, string>();
for (const v of verified) {
  if (WEAK.has(v.srcRef)) continue;
  poolMap.set(v.srcRef, ((poolMap.get(v.srcRef) ?? '') + ' ' + v.extract).slice(0, 1500));
}
const weakFacts = verified.filter(v => WEAK.has(v.srcRef));
console.log(`testing ${weakFacts.length} weak-source facts against independent pools`);
for (const v of weakFacts) {
  const pools = [...poolMap.entries()];
  const mc = await minicheckCheck(pools.slice(0, 12).map(([, doc]) => ({ claim: v.faitVerifie ?? v.fait, document: doc.slice(0, 1000) })));
  const confirmed = mc?.results?.some((r: any) => r?.label === 'supported') ?? false;
  const hits = mc?.results?.map((r: any, i: number) => r?.label === 'supported' ? pools[i][0] : null).filter(Boolean);
  console.log(`${confirmed ? 'CORROBORATED' : 'DISCARD'} [SRC-${v.srcRef}] ${(v.faitVerifie ?? v.fait).slice(0, 100)}${confirmed ? ' by SRC-' + hits?.join(',SRC-') : ''}`);
}
