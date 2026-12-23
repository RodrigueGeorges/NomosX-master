import { readFileSync } from 'fs';
const verified = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
const d = JSON.parse(readFileSync('scripts/v14ckpt-d-result.json', 'utf8'));
const { deterministicEntityCheck } = await import('../lib/agent/fact-verifier');
console.log('══ entity_mismatch deep audit (8 samples) ══');
for (const row of d.rows.filter((x: any) => x.reason === 'entity_mismatch').slice(0, 8)) {
  const fact = verified.find((v: any) => v.id === row.factId);
  if (!fact) continue;
  const ec = deterministicEntityCheck(row.sentence, fact.extract, fact.context ?? '');
  const realIntro = ec.missing.filter((m: string) => !/^(the|a|an)$/i.test(m));
  console.log(`── [${row.factId}] missing: ${JSON.stringify(ec.missing.slice(0, 5))}`);
  console.log(`   S: ${row.sentence.slice(0, 120)}`);
}
console.log('\n══ verbatim_overlap samples ══');
for (const row of d.rows.filter((x: any) => x.reason === 'verbatim_overlap').slice(0, 3)) {
  console.log(`── overlap ${row.overlap} words: ${row.sentence.slice(0, 130)}`);
}
console.log('\n══ supported sample check ══');
for (const row of d.rows.filter((x: any) => x.supported).slice(0, 4)) {
  console.log(`✓ [${row.factId}] ${row.sentence.slice(0, 120)}`);
}
