import { writeFileSync } from 'node:fs';
const { preflightJuryAvailability } = await import('../lib/agent/binary-criteria-judge');
const pre = await preflightJuryAvailability();
writeFileSync('scripts/preflight-debug.json', JSON.stringify(pre, null, 1));
console.log('families:', pre.independentFamilies, 'launchable:', pre.launchable);
for (const s of pre.seats) console.log(' ', s.label, s.ok ? 'OK' : 'DEAD', s.latencyMs + 'ms', 'fallback=' + s.usedFallback, (s.error ?? '').slice(0, 110));
process.exit(0);
