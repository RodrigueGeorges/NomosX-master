const { deterministicEntityCheck, extractEntities, extractPresentInSource } = await import('../lib/agent/fact-verifier');
import { readFileSync } from 'node:fs';

const bench = JSON.parse(readFileSync('scripts/verifier-bench-v2.json', 'utf8'));
const pairs = [...bench.gold, ...bench.altered];

console.log('── entity extraction samples ──');
for (const id of ['n1', 'n13', 'alt2', 'alt13']) {
  const p = pairs.find(x => x.id === id);
  console.log(id, '→', JSON.stringify(extractEntities(p.claim)));
}
console.log('');
console.log('── entity check on all pairs ──');
let truePass = 0, trueTotal = 0, falseBlock = 0, falseTotal = 0;
for (const p of pairs) {
  const r = deterministicEntityCheck(p.claim, p.extract);
  const isTrue = p.gold === 'true' && p.kind === 'gold';
  if (isTrue) { trueTotal++; if (r.pass) truePass++; else console.log('  TRUE BLOCKED:', p.id, 'missing:', r.missing.join(', '), '|', p.claim.slice(0, 70)); }
  if (p.gold === 'false') { falseTotal++; if (!r.pass) falseBlock++; else console.log('  FALSE PASSED:', p.id, p.mutation ?? '', '|', p.claim.slice(0, 70)); }
}
console.log(`entity check: trues pass ${truePass}/${trueTotal}, falses blocked ${falseBlock}/${falseTotal}`);
console.log('');
console.log('── extract presence (self-test: extract in itself) ──');
console.log('  trivial case:', extractPresentInSource('the quick brown fox jumps', 'xx the quick brown fox jumps yy'));
console.log('  html entity tolerance:', extractPresentInSource("struck Riyadh's Kingdom Tower", 'struck Riyadh&rsquo;s Kingdom Tower'));
process.exit(0);
