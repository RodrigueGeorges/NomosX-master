try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const llmMod = await imp('../lib/llm/unified-llm');
import { readFileSync, writeFileSync } from 'fs';
const callLLM = llmMod.callLLM;
const pool = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
let cost = 0;

async function kimiCheck(system: string, user: string): Promise<string> {
  const r = await callLLM({ task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 400, maxCostUsd: 0.03, disableThinking: true, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  cost += r.costUsd ?? 0;
  return String(r.content ?? '');
}

// verify analysis: deterministic entities + kimi attribution
async function verifyAnalysis(texte: string, appuis: string[]): Promise<{ pass: boolean; reason: string }> {
  const appuiFacts = appuis.map(id => pool.find((f: any) => f.id === id)).filter(Boolean);
  const unionExtract = appuiFacts.map((f: any) => f.extract + ' ' + (f.faitVerifie ?? f.fait)).join(' ');
  const hay = fv.normalizeText(unionExtract + ' ' + appuiFacts.map((f: any) => f.context ?? '').join(' '));
  const ents = fv.extractEntities(texte);
  const missing = ents.filter((e: string) => !hay.includes(fv.normalizeText(e)));
  const nums = texte.match(/\b(19|20)\d{2}\b|\b\d+(?:[.,]\d+)?\s*(%|percent|million|billion|thousand)?\b/g) ?? [];
  for (const n of nums) { if (!hay.includes(fv.normalizeText(n))) missing.push(n); }
  if (missing.length) return { pass: false, reason: 'entities absent: ' + missing.join(',') };
  const facts = appuiFacts.map((f: any) => `[${f.id}] ${f.fait}`).join('\n');
  const verdict = await kimiCheck(
    'You audit an analysis sentence against its supporting facts. Does it attribute to an actor a position, act or date absent from the appuis? Any factual claim not directly in the appuis is a violation. Check the OBJECT of attributed positions. Interpretation clearly framed as inference is fine. Answer YES (clean) or NO — reason.',
    `APPUIS FACTS:\n${facts}\n\nANALYSIS: ${texte}`
  );
  const pass = /^\s*YES/i.test(verdict);
  return { pass, reason: pass ? 'ok' : verdict.slice(0, 150) };
}

async function verifyFait(texte: string, fact: any): Promise<{ pass: boolean; reason: string }> {
  const ec = fv.deterministicEntityCheck(texte, fact.extract, fact.context ?? '');
  if (!ec.pass) return { pass: false, reason: 'entity: ' + (ec.missing ?? []).join(',') };
  const sense = await kimiCheck(
    'Does the sentence preserve the sense, strength and modality of the source fact? Date anchor and past-tense conversion explicitly allowed. Answer YES or NO — reason.',
    `FACT: ${fact.faitVerifie ?? fact.fait}\n\nSENTENCE: ${texte}`
  );
  if (!/^\s*YES/i.test(sense)) return { pass: false, reason: 'sense: ' + sense.slice(0, 100) };
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: texte, document: doc }]);
  if (r?.results?.[0]?.label !== 'supported') return { pass: false, reason: 'minicheck' };
  return { pass: true, reason: 'ok' };
}

// ── 1. answer[2] — third answer sentence, bounded by F56/F54/F18/F45 ──
const answerAppuis = ['F56', 'F54', 'F18', 'F45'];
const answerCandidates = [
  'For Palestinian diplomacy, the bargaining position shrinks further: the Arab Peace Initiative framework that Palestinians treat as the minimum terms now competes with bilateral tracks, while Gulf funding sustains institutions without restoring leverage and every attempt to resolve the refugee question since 1948 has failed.',
  'Palestinian diplomacy loses its leverage on both tracks: the collective framework Palestinians regard as the minimum is bypassed by bilateral normalization, and the Gulf funding that sustains Palestinian institutions has not translated into political gains.',
];
let answer2: string | null = null;
for (const cand of answerCandidates) {
  const v = await verifyAnalysis(cand, answerAppuis);
  console.log('answer2 candidate:', v.pass ? 'PASS' : 'FAIL', '|', v.reason.slice(0, 90));
  if (v.pass) { answer2 = cand; break; }
}
if (!answer2) {
  // glm rewrite attempt bounded strictly
  const rw = await callLLM({
    task: 'analysis', temperature: 0.2, maxTokens: 200, maxCostUsd: 0.03, disableThinking: true,
    messages: [
      { role: 'system', content: 'Write ONE analysis sentence (max 60 words) answering part of: how does Arab-Israeli normalization affect Palestinian diplomatic positioning? Use ONLY what the given facts state — every proper noun, date and number must come from them. Interpretive synthesis only, no new factual claims.' },
      { role: 'user', content: answerAppuis.map(id => { const f = pool.find((x: any) => x.id === id); return `[${id}] ${f.fait}`; }).join('\n') },
    ],
  });
  cost += rw.costUsd ?? 0;
  const cand = String(rw.content ?? '').trim();
  const v = await verifyAnalysis(cand, answerAppuis);
  console.log('answer2 glm candidate:', v.pass ? 'PASS' : 'FAIL', '|', v.reason.slice(0, 90), '|', cand.slice(0, 80));
  if (v.pass) answer2 = cand;
}

// ── 2. date repairs for F10/F13 sentences ──
const note = readFileSync('scripts/v16-note-draft.md', 'utf8');
const lines = note.split('\n');
const repairs: Array<{ id: string; datePrefix: string }> = [
  { id: 'F13', datePrefix: 'In December 2026, ' },
  { id: 'F10', datePrefix: 'In December 2026, ' },
];
let fixedCount = 0;
for (const rep of repairs) {
  const idx = lines.findIndex(l => l.includes(`[${rep.id}]`) && !l.startsWith('*') && !new RegExp(`\b(19|20)\d{2}\b|January|February|March|April|May|June|July|August|September|October|November|December`).test(l));
  if (idx < 0) { console.log(rep.id, 'no undated line found (maybe already dated)'); continue; }
  const fact = pool.find((f: any) => f.id === rep.id);
  const orig = lines[idx].replace(new RegExp(`\s*\[${rep.id}\]\s*$`), '');
  // minimal transformation: prepend date, shift to past where trivially possible
  const candidates = [
    rep.datePrefix + orig.charAt(0).toLowerCase() + orig.slice(1),
    rep.datePrefix + orig,
  ];
  let done = false;
  for (const cand of candidates) {
    const v = await verifyFait(cand, fact);
    if (v.pass) {
      lines[idx] = cand + ` [${rep.id}]`;
      console.log(rep.id, 'dated+verified:', cand.slice(0, 70));
      fixedCount++;
      done = true;
      break;
    } else console.log(rep.id, 'candidate fail:', v.reason.slice(0, 70));
  }
  if (!done) console.log(rep.id, 'COULD NOT VERIFY dated version — left as-is');
}

// ── 3. inject answer2 into note section a ──
if (answer2) {
  const aIdx = lines.findIndex(l => l.startsWith('### a)'));
  const bIdx = lines.findIndex(l => l.startsWith('### b)'));
  // append after the last answer analysis line before section b
  const insertAt = bIdx - 1;
  lines.splice(insertAt, 0, `\n*NomosX analysis [${answerAppuis.join(', ')}]:* ${answer2}\n`);
  console.log('answer2 injected');
} else {
  console.log('WARNING: no verified answer2 — section a stays short');
}
writeFileSync('scripts/v16-note-draft.md', lines.join('\n'));
writeFileSync('scripts/v16-repair-report.json', JSON.stringify({ answer2, fixedCount, costUsd: cost }, null, 1));
console.log('repair complete — $' + cost.toFixed(4));
process.exit(0);
