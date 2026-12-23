try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const llmMod = await imp('../lib/llm/unified-llm');
import { readFileSync, writeFileSync } from 'fs';
const callLLM = llmMod.callLLM;
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const final = JSON.parse(readFileSync('scripts/v16ckpt-final-units.json', 'utf8'));
const delphi = JSON.parse(readFileSync('scripts/v16ckpt-delphi.json', 'utf8'));
let cost = 0;
const lines = readFileSync('scripts/v16-note-draft.md', 'utf8').split('\n');
const log: string[] = [];

// 1. capitalize Trump in the F13 repair artifact
for (let i = 0; i < lines.length; i++) {
  if (lines[i].startsWith('In December 2026, trump argued')) {
    lines[i] = lines[i].replace('trump argued', 'Trump argued');
    log.push('F13 capitalization fixed');
  }
}

// 2. F10 dating — verify and splice
const f10 = pool.find((f: any) => f.id === 'F10');
const idx10 = lines.findIndex(l => /\[F10\]/.test(l) && !l.startsWith('*') && !/December|May|20\d{2}/.test(l));
if (idx10 >= 0) {
  const sent = 'In December 2026, Donald Trump voiced optimism that Saudi Arabia would soon become a party to the Abraham Accords.';
  const ec = fv.deterministicEntityCheck(sent, f10.extract, f10.context ?? '');
  const doc = `${f10.context ?? ''} ${f10.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: sent, document: doc }]);
  const senseR = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 200, maxCostUsd: 0.02, disableThinking: true,
    messages: [
      { role: 'system', content: 'Does the sentence preserve the sense, strength and modality of the source fact? Date anchor and past-tense conversion explicitly allowed. Answer YES or NO — reason.' },
      { role: 'user', content: `FACT: ${f10.faitVerifie ?? f10.fait}\n\nSENTENCE: ${sent}` },
    ],
  });
  cost += senseR.costUsd ?? 0;
  const senseOk = /^\s*YES/i.test(String(senseR.content ?? ''));
  if (ec.pass && senseOk && r?.results?.[0]?.label === 'supported') {
    lines[idx10] = sent + ' [F10]';
    log.push('F10 dated+verified+spliced');
  } else {
    log.push(`F10 verification failed (entity:${ec.pass} sense:${senseOk} mc:${r?.results?.[0]?.label}) — sentence dropped`);
    lines.splice(idx10, 1);
  }
}

// 3. inject answer[0] at the top of section a if absent
const a0 = final.units.find((u: any) => u.loc === 'answer[0]');
if (a0 && !readFileSync('scripts/v16-note-draft.md', 'utf8').includes(a0.finalTexte.slice(0, 40))) {
  const aIdx = lines.findIndex(l => l.startsWith('### a)'));
  lines.splice(aIdx + 1, 0, '', `*NomosX analysis [${(a0.appuis ?? []).join(', ')}]:* ${a0.finalTexte}`);
  log.push('answer[0] injected at section a top');
}

// 4. Miller introduction at first mention
for (let i = 0; i < lines.length; i++) {
  const j = lines[i].indexOf('Aaron David Miller');
  if (j >= 0 && !lines[i].includes('Carnegie')) {
    lines[i] = lines[i].replace('Aaron David Miller', 'Aaron David Miller of the Carnegie Endowment');
    log.push('Miller introduced with affiliation');
    break;
  }
}

// 5. scenario presentation — replace degenerate CI with method spread
const spreadOf = (s: any): [number, number] => {
  const vals = [s.calibratedProbability, s.extremizedEstimate, s.expertEstimate].filter(v => typeof v === 'number');
  return [Math.min(...vals), Math.max(...vals)];
};
for (let i = 0; i < lines.length; i++) {
  const m = lines[i].match(/^\*\*Scenario (\d)/);
  if (!m) continue;
  const s = delphi.scenarios[parseInt(m[1], 10) - 1];
  const [lo, hi] = spreadOf(s);
  lines[i] = lines[i].replace(/\(90% interval [\d–%]+\)/, `(estimate spread across Delphi methods: ${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%)`);
}
log.push('scenario intervals presented as method spread (bootstrap CI degenerate at extremization)');

writeFileSync('scripts/v16-note-draft.md', lines.join('\n'));
const wc = lines.join('\n').split(/\s+/).length;
log.push(`word count now: ${wc}`);
console.log(log.join('\n'));
console.log('cost $' + cost.toFixed(4));
writeFileSync('scripts/v16-polish-log.json', JSON.stringify({ log, costUsd: cost }, null, 1));
process.exit(0);
