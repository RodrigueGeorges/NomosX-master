/** Validate candidate insertion sentences through the same stack:
 *  overlap / entity / floating / kimi-sense / MiniCheck. Only PASSers may
 *  be spliced into the note. */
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
  { tag: 'b-poll1', id: 'F200', texte: 'The Washington Institute Gulf public opinion survey was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys.' },
  { tag: 'b-poll2', id: 'F207', texte: 'The survey covered 1,000 respondents per country with a margin of error of approximately plus or minus 3.12 to 3.15 percentage points at the 95 percent confidence level.' },
  { tag: 'b-iran', id: 'F201', texte: 'In that survey, the share of respondents identifying Iran as an enemy became the majority in every country polled except Bahrain, ranging from 67 to 83 percent.' },
  { tag: 'b-mou', id: 'F203', texte: 'On June 17, 2026, the United States and Iran signed a 14-point memorandum of understanding to end hostilities, brokered by Pakistan and Qatar.' },
  { tag: 'b-khamenei', id: 'F205', texte: 'During the February-July 2026 U.S.-Israeli military campaign against Iran, strikes targeted Iranian military and government sites as well as Supreme Leader Ali Khamenei and other senior leaders.' },
  { tag: 'c-path', id: 'F5', texte: 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom was open to joining the Abraham Accords as long as there was "a clear path" toward a two-state solution.' },
  { tag: 'c-api', id: 'F56', texte: 'The Palestinian people viewed the Arab Peace Initiative as laying down the least conditions needed to negotiate a two-state peace agreement.' },
  { tag: 'c-refugees', id: 'F18', texte: 'Attempts to settle the question of Palestinian refugees, which started in 1948, have uniformly come to nothing.' },
  { tag: 'c-close', id: 'F159', texte: 'After meeting Israeli Prime Minister Gadi Eisenkot in Florida, Trump said Saudi Arabia was "very close" to joining the Abraham Accords.' },
  { tag: 'c-meeting', id: 'F170', texte: 'The Saudi readiness statements followed a meeting between Eisenkot and U.S. President Donald Trump.' },
  { tag: 'c-nuke1', id: 'F176', texte: 'The Wall Street Journal reported that Trump is insisting Saudi Arabia establish diplomatic relations with Israel before Washington finalizes a multibillion-dollar civilian nuclear cooperation agreement.' },
  { tag: 'c-nuke2', id: 'F178', texte: 'A senior U.S. administration official said the exchange of diplomatic notes required to bring the agreement into force would not take place until Riyadh met that condition.' },
  { tag: 'c-inss', id: 'F131', texte: 'An assessment by Israel’s Institute for National Security Studies concluded that normalization with Israel is not currently on Saudi Arabia’s agenda.' },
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
      { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens, one expert becomes consensus, modality shifts, causality or chronology is added, intensity is amplified. EXPLICITLY ALLOWED: the date anchor the fact itself carries; past-tense conversion of the same event; near-synonyms that neither harden nor soften. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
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
writeFileSync('scripts/v17-insert-results.json', JSON.stringify(results, null, 1));
process.exit(0);
