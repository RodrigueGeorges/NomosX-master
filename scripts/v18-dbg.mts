import { readFileSync } from 'fs';
const fv = await import('../lib/agent/fact-verifier');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
for (const id of ['F209','F215','F221']) {
  const f = base.find(x => x.id === id)!;
  const claim = String(f.faitVerifie ?? f.fait);
  const ents = fv.extractEntities(claim);
  console.log(id, 'entities:', JSON.stringify(ents));
  const ec = fv.deterministicEntityCheck(claim, String(f.extract ?? ''), String(f.context ?? ''));
  console.log('  missing:', JSON.stringify(ec.missing));
}
process.exit(0);
