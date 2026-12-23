import { readFileSync } from 'fs';
const verified = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
const d = JSON.parse(readFileSync('scripts/v14ckpt-d-result.json', 'utf8'));
const { deterministicEntityCheck } = await import('../lib/agent/fact-verifier');
for (const row of d.rows.filter((x: any) => x.reason === 'entity_mismatch').slice(0, 6)) {
  const fact = verified.find((v: any) => v.id === row.factId);
  if (!fact) continue;
  const ec = deterministicEntityCheck(row.sentence, fact.extract, fact.context ?? '');
  console.log('── sentence:', row.sentence.slice(0, 110));
  console.log('   missing:', JSON.stringify(ec.missing));
  console.log('   extract:', fact.extract.slice(0, 140));
  console.log('');
}
