import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const base: any[] = JSON.parse(readFileSync('scripts/v19-base.json', 'utf8'));
const f = base.find(x => x.id === 'F235')!;
const claim = String(f.fait);
const doc = `${f.context ?? ''} ${f.extract}`.slice(0, 1400);
const r = await (await import('../lib/quant/minicheck-client')).minicheckCheck([{ claim, document: doc }]);
const m = r?.results?.[0];
console.log('F235', JSON.stringify({minicheck:m?.label,score:m?.score,raw:m?.raw}));
process.exit(0);
