try { (process as any).loadEnvFile('.env.local'); } catch { }
import { readFileSync } from 'fs';
const fvMod:any = await import('../lib/agent/fact-verifier');
const fv = fvMod.default ?? fvMod;
const b = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json','utf8'));
const k = b.find((x:any)=>(x.fait||'').includes('Khartoum'));
const s1 = 'Members of the Arab League passed the Khartoum Resolution, declaring no peace, no recognition and no negotiations with Israel';
const ec = fv.deterministicEntityCheck(s1, k.extract, k.context ?? '');
console.log('Khartoum case — pass:', ec.pass, 'missing:', ec.missing);
