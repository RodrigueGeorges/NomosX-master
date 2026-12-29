import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const mcMod = await import('../lib/quant/minicheck-client');
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const wi = readFileSync('scripts/v17-sources/policynote168.utf8.txt', 'utf8');
const i = wi.indexOf('28% of Saudis agreed');
const extract = wi.slice(Math.max(0, i - 350), i + 550).replace(/\s+/g, ' ');
const fact = '28% of Saudis agreed that "allowing Saudi business to have business relations with Israeli companies" would be a neutral development, far higher than the 3% who characterized it as a positive one.';
const doc = `Washington Institute Policy Note 168 discussion of business ties with Israelis ${extract}`.slice(0, 1400);
const r = await mcMod.minicheckCheck([{ claim: fact, document: doc }]);
const res = r?.results?.[0] ?? {};
console.log('F202 ->', res.label, res.raw ?? '');
if (res.label === 'supported') { base.push({ id: 'F202', srcRef: 'V20', extract, context: 'WI PN168 business ties discussion', fait: fact, faitVerifie: fact }); writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1)); }
console.log('base', base.length);
process.exit(0);
