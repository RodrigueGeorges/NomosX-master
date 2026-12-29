import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const mcMod = await import('../lib/quant/minicheck-client');
const llmMod = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const minicheckCheck = mcMod.minicheckCheck;
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
function overlapDirective(sentence: string, extractRaw: string): number {
  const extract = extractRaw.replace(/"[^"]*"|“[^”]*”/g, ' ');
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = fv.normalizeText(sentence).split(' ').map((w: string) => properSet.has(w) ? '#' : w);
  const ej = fv.normalizeText(extract).split(' ').map((w: string) => properSet.has(w) ? '#' : w).join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.includes('#')) continue;
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
const FLOATING = /all these countries|the nations talked about|this Iranian accord|these accords\b/i;
const CANDS: Array<{ tag: string; id: string; texte: string }> = [
  { tag: 'b-poll2', id: 'F207', texte: 'The margin of error by country ranged from ±3.12 to ±3.15 percentage points at the 95% confidence level, on samples of 1,000 respondents.' },
];
const needSense: any[] = [];
const results: Record<string, any> = {};
for (const c of CANDS) {
  const fact = base.find(f => f.id === c.id);
  if (!fact) { results[c.tag] = { pass: false, reason: 'no_fact' }; continue; }
  const ov = overlapDirective(c.texte, (fact.extract ?? '') + ' ' + (fact.faitVerifie ?? fact.fait));
  if (ov > 7) { results[c.tag] = { pass: false, reason: 'verbatim_overlap', detail: String(ov) }; continue; }
  const ec = fv.deterministicEntityCheck(c.texte, fact.extract, fact.context ?? '');
  if (!ec.pass) { results[c.tag] = { pass: false, reason: 'entity_mismatch', detail: (ec.missing ?? []).join(',') }; continue; }
  if (FLOATING.test(c.texte)) { results[c.tag] = { pass: false, reason: 'floating_referent' }; continue; }
  needSense.push({ c, fact });
}
for (let i = 0; i < needSense.length; i += 6) {
  const batch = needSense.slice(i, i + 6);
  const body = batch.map((b, j) => `### PAIR ${j + 1}\nSOURCE FACT: ${b.fact.faitVerifie ?? b.fact.fait}\nPUBLISHED SENTENCE: ${b.c.texte}`).join('\n\n');
  const resp = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1200, maxCostUsd: 0.05, disableThinking: true,
    messages: [
      { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens, one expert becomes consensus, modality shifts, causality or chronology is added, intensity is amplified. EXPLICITLY ALLOWED: the date anchor the fact itself carries; past-tense conversion of the same event; near-synonyms that neither harden nor soften; attribution already present in the source fact. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
      { role: 'user', content: body },
    ],
  });
  const text = String(resp.content ?? '');
  batch.forEach((b, j) => {
    const m = text.match(new RegExp(`PAIR\\s+${j + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
    if (!m) results[b.c.tag] = { pass: false, reason: 'sense_unparseable' };
    else results[b.c.tag] = m[1].toUpperCase() === 'YES' ? { pass: true, stage: 'sense' } : { pass: false, reason: 'sense_strength_modality', detail: (m[2] ?? '').slice(0, 150) };
  });
}
for (const b of needSense) {
  if (!results[b.c.tag]?.pass) continue;
  const doc = `${b.fact.context ?? ''} ${b.fact.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: b.c.texte, document: doc }]);
  const label = r?.results?.[0]?.label ?? 'unjudged';
  results[b.c.tag] = label === 'supported' ? { pass: true, stage: 'minicheck' } : { pass: false, reason: 'minicheck', detail: label };
}
for (const c of CANDS) console.log(`${c.tag} [${c.id}] -> ${results[c.tag]?.pass ? 'PASS' : 'FAIL'} ${results[c.tag]?.reason ?? ''} ${results[c.tag]?.detail ?? ''}`);
writeFileSync('scripts/v17-insert-results10.json', JSON.stringify(results, null, 1));
process.exit(0);
