/**
 * NLI premise/hypothesis order probe (brief v13 §C) — 10 obvious pairs,
 * live, in both argument orders. Answers two questions:
 *   1. does the local model discriminate AT ALL (the eval chain showed
 *      1287/1287 entailment @ constant 0.8932 — a constant, not a model)
 *   2. is (claim, source) the correct order — inverted-order behavior tells
 */
const { classifyNLI } = await import('../lib/agent/nli-engine');

// (claim, passage, expected) — obvious by construction
const pairs: Array<[string, string, string]> = [
  ['The sky is blue.', 'The sky is blue on a clear day.', 'entailment'],
  ['Water boils at 100 degrees Celsius at sea level.', 'At sea level, water reaches its boiling point at 100°C.', 'entailment'],
  ['Paris is the capital of France.', 'Paris has been the capital of France for centuries.', 'entailment'],
  ['The earth orbits the sun.', 'The earth completes one orbit around the sun every 365 days.', 'entailment'],
  ['Shakespeare wrote Hamlet.', 'Hamlet is a tragedy written by William Shakespeare.', 'entailment'],
  ['The moon is made of cheese.', 'The moon is a rocky body with a cratered surface.', 'contradiction-neutral'],
  ['Einstein invented the telephone.', 'Einstein developed the theory of relativity in physics.', 'neutral'],
  ['Cats are reptiles.', 'Cats are small domesticated mammals of the species Felis catus.', 'contradiction-neutral'],
  ['The French Revolution happened in 1989.', 'The French Revolution began in 1789.', 'contradiction'],
  ['Bananas grow on trees in Antarctica.', 'Bananas are tropical fruits that grow in warm climates.', 'contradiction-neutral'],
];

console.log('══ ordre PRODUCTION: classifyNLI(claim, passage) ══');
for (const [claim, passage, expected] of pairs) {
  const r = await classifyNLI(claim, passage);
  console.log(`${r.verdict.padEnd(14)} conf=${r.confidence.toFixed(4)} src=${r.source} | attendu=${expected} | ${claim.slice(0, 45)}`);
}

console.log('\n══ ordre INVERSÉ: classifyNLI(passage, claim) — témoin ══');
for (const [claim, passage] of pairs.slice(0, 4)) {
  const r = await classifyNLI(passage, claim);
  console.log(`${r.verdict.padEnd(14)} conf=${r.confidence.toFixed(4)} src=${r.source} | ${claim.slice(0, 45)}`);
}
process.exit(0);
