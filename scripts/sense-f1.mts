try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const scMod = await imp('../lib/agent/sense-control');
import { readFileSync } from 'fs';
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const f = pool.find((x: any) => x.id === 'F1');
const factWithMeta = `[Source published May 2026] ${f.faitVerifie ?? f.fait}`;
const r = await scMod.llmSenseControl('In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.', factWithMeta);
console.log('F1', r.pass ? 'PASS' : 'FAIL', '-', r.reason.slice(0, 150));
process.exit(0);
