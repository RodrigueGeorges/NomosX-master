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

// fact sentences: factId = primary evidence; extraIds widen the MiniCheck doc
const FACTS: Array<{ tag: string; id: string; extra?: string[]; texte: string }> = [
  { tag: 'n6', id: 'F24', texte: 'In 2020, Israel and several Arab states signed the Abraham Accords.' },
  { tag: 'n10', id: 'F203', texte: 'On June 17, 2026, Washington and Tehran signed a 14-point memorandum, mediated by Pakistan and Qatar, to halt the fighting.' },
  { tag: 'n12', id: 'F61', texte: 'On Dec. 9, Iran-backed Houthi fighters fired a projectile that struck the Kingdom Tower in Riyadh, injuring 13 people.' },
  { tag: 'n25', id: 'F5', texte: 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom could join the Abraham Accords provided "a clear path" to a two-state solution existed.' },
  { tag: 'n28', id: 'F184', texte: 'The kingdom is ready to host discussions with Prime Minister Gadi Eisenkot and President Mahmoud Abbas about a pathway to a two-state solution, offered in return for normalization between Israel and the Arab states.' },
  { tag: 'n30', id: 'F176', extra: ['F177', 'F157', 'F153'], texte: 'Trump has made Saudi normalization a condition for finalizing the kingdom\'s multibillion-dollar civilian nuclear agreement.' },
  { tag: 'n33', id: 'F54', texte: 'Billions for Palestinian refugees, salaries and public services have long come from Saudi Arabia, the UAE and Qatar.' },
  { tag: 'n35', id: 'F112', texte: 'Near unanimity backs a bigger Arab peacemaking role in the conflict: agreement ranges from 80% in Kuwait to 94% in Qatar.' },
  { tag: 'n27', id: 'F180', texte: 'Prime Minister Gadi Eisenkot pledged during his election campaign against establishing a Palestinian state under his leadership.' },
  { tag: 'n28b', id: 'F184', texte: 'The kingdom is ready to host discussions with Prime Minister Gadi Eisenkot and President Mahmoud Abbas about a pathway to a two-state solution, offered in return for normalization between Israel and the Arab states.' },
];
const ANALYSES: Array<{ tag: string; texte: string; appuis: string[] }> = [
  { tag: 'answer2', texte: 'Palestinian diplomacy lost its collective Arab shield: the statehood demand survives only as a Saudi condition that Israel\'s government rejects, while Washington makes the kingdom\'s nuclear pact contingent on normalization.', appuis: ['F60', 'F180', 'F176', 'F177'] },
  { tag: 'n13', texte: 'The Mecca pact\'s mutual-defense clause — an attack on one signatory is treated as an attack on all — marks a shift from bilateral security ties toward multilateral deterrence.', appuis: ['F102', 'F142', 'F125'] },
];

const results: Record<string, any> = {};
const needSense: any[] = [];
for (const c of FACTS) {
  const fact = base.find(f => f.id === c.id);
  if (!fact) { results[c.tag] = { pass: false, reason: 'no_fact' }; continue; }
  const doc = [fact, ...(c.extra ?? []).map(id => base.find(f => f.id === id)).filter(Boolean)]
    .map(f => `${f.context ?? ''} ${f.extract}`).join(' ');
  const ov = overlapDirective(c.texte, doc);
  if (ov > 7) { results[c.tag] = { pass: false, reason: 'verbatim_overlap', detail: String(ov) }; continue; }
  const ec = fv.deterministicEntityCheck(c.texte, fact.extract, fact.context ?? '');
  if (!ec.pass) { results[c.tag] = { pass: false, reason: 'entity_mismatch', detail: (ec.missing ?? []).join(',') }; continue; }
  if (FLOATING.test(c.texte)) { results[c.tag] = { pass: false, reason: 'floating_referent' }; continue; }
  needSense.push({ c, fact, doc });
}
// analyses: kimi attribution audit
{
  const batchText = ANALYSES.map((a, i) => {
    const facts = a.appuis.map(id => { const f = base.find(x => x.id === id); return f ? `[${id}] ${f.faitVerifie ?? f.fait}` : `[${id}] MISSING`; }).join('\n');
    return `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${facts}\nANALYSIS TEXT: ${a.texte}`;
  }).join('\n\n');
  const resp = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 800, maxCostUsd: 0.04, disableThinking: true,
    messages: [
      { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
      { role: 'user', content: batchText },
    ],
  });
  const text = String(resp.content ?? '');
  ANALYSES.forEach((a, i) => {
    const m = text.match(new RegExp(`ANALYSIS\\s+${i + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
    results[a.tag] = m ? (m[1].toUpperCase() === 'YES' ? { pass: true, stage: 'appuis' } : { pass: false, reason: 'appuis', detail: (m[2] ?? '').slice(0, 150) }) : { pass: false, reason: 'unparsed' };
  });
}
// sense batch for fact sentences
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
  const r = await minicheckCheck([{ claim: b.c.texte, document: b.doc.slice(0, 1400) }]);
  const label = r?.results?.[0]?.label ?? 'unjudged';
  results[b.c.tag] = label === 'supported' ? { pass: true, stage: 'minicheck' } : { pass: false, reason: 'minicheck', detail: label };
}
for (const c of [...FACTS, ...ANALYSES]) console.log(`${c.tag} -> ${results[c.tag]?.pass ? 'PASS' : 'FAIL'} ${results[c.tag]?.reason ?? ''} ${results[c.tag]?.detail ?? ''}`);
writeFileSync('scripts/v17-judgefix-results.json', JSON.stringify(results, null, 1));
process.exit(0);
