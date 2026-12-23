try { (process as any).loadEnvFile('.env.local'); } catch { }
import { readFileSync } from 'fs';
const fvMod:any = await import('../lib/agent/fact-verifier');
const fv = fvMod.default ?? fvMod;
const b = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json','utf8'));
const miller = b.find((x:any)=>(x.fait||'').includes('Miller'));
const sentence = 'In May 2026, Aaron David Miller stated that Trump\'s appeal would be very unlikely to succeed, partly because of regional rivalries between nations';
const ec = fv.deterministicEntityCheck(sentence, miller.extract, miller.context ?? '');
console.log('pass:', ec.pass, 'missing:', ec.missing);
