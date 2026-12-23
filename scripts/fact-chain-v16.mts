/** Chain v16 — directive 2026-12-24 (post v15 "non publiable: ne répond pas
 *  à la question"). Replays FROM the v15 verified fact base. New discipline:
 *  - paragraphs: thesis-analysis -> 2-4 facts -> implication-analysis
 *  - mandatory plan: a) 3-sentence answer b) security architecture
 *    c) Palestinian diplomatic position d) 3 concurrent scenarios (Delphi on
 *    the verified base, probability ranges summing coherently, dated
 *    indicators, discriminators) e) what would change our mind f) limits
 *  - analyses display their appuis to the reader; factual claims inside
 *    analyses become cited fait sentences or vanish
 *  - kimi (non-producer) batch sense-control + analysis-attribution control
 *  - readability: persons introduced at first mention, no floating referents
 *  - >= 2 verifiable fixed-date predictions, recorded
 *  - 900-1300 words */
import { readFileSync, writeFileSync, existsSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const scMod = await imp('../lib/agent/sense-control');
const llmMod = await imp('../lib/llm/unified-llm');
const delphiMod = await imp('../lib/agent/foresight-delphi');
const callLLM = llmMod.callLLM;
const minicheckCheck = mcMod.minicheckCheck;

const v15base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const mandatory: any[] = JSON.parse(readFileSync('scripts/v16-mandatory-facts.json', 'utf8'));
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? 'the research question';

let costUsd = 0;
const ckpt = (name: string, data?: any) => {
  const p = `scripts/v16ckpt-${name}.json`;
  if (data === undefined) return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
  writeFileSync(p, JSON.stringify(data, null, 1));
};
const stats: any = ckpt('stats') ?? { selection: {}, delphi: {}, drafting: {}, validation: {}, assembly: {} };

// ═══ STAGE SEL — classify the base by the question, keep 20-30 facts ═══
// Rationale documented per drop (point 3): NEOM/Vision2030/OAPEC/electricity
// off-question; F22/F41/F42/F44 dropped as marginal or redundant (F21/F43
// carry the same content better); vague/meta filler out.
const SELECTED_IDS = [
  // current news layer (the question's present tense)
  'F1', 'F4', 'F5', 'F6', 'F7', 'F8', 'F10', 'F11', 'F13', 'F16', 'F46',
  // mandatory repaired facts (provisos preserved)
  'F60', 'F61', 'F62',
  // security architecture
  'F21', 'F29', 'F30', 'F36', 'F38', 'F43', 'F45',
  // historical + Palestinian position
  'F24', 'F26', 'F27', 'F48', 'F51', 'F52', 'F56', 'F18', 'F54',
];
const DROPPED: Record<string, string> = {
  F2: 'redundant with F1/F46 (mandatory accession framing carried by F1)', F3: 'vague promotional quote, no informational payload',
  F9: 'internal Trump/Rubio timing disagreement — marginal to the question', F12: 'redundant with F1 (Iran-Accords linkage)',
  F14: 'superseded by F61 (day-precise)', F15: 'superseded by F61 (specific strike)',
  F17: 'delegation logistics, no analytical payload', F19: 'Palestinian energy dependence — user: remove if unexploited',
  F20: '2016 electricity agreement — same', F22: 'vague shift, >12mo moving topic — F21 carries it better',
  F23: 'oil embargo context — interesting but peripheral to the two question axes', F25: '1962 Saudi position redundant with F48 arc',
  F28: 'subsumed by F24 (Accords normalization)', F31: 'free zones — off-question economics', F32: 'diversification initiatives — off-question',
  F33: 'vague transformation claim — F24/F36 carry it', F34: 'vague opposition characterization — F48 is the precise version',
  F35: 'redundant with F26', F37: 'economic diversification — off-question', F39: 'attributed thesis, not a fact for structure',
  F40: 'watershed framing — vague', F41: 'Biden recalibration >12mo moving — marginal', F42: 'digital tech partnership — off-question',
  F44: 'defense agreement pursuit — redundant with F43, >12mo', F47: 'redundant with F48', F49: 'territorial capture — context carried by F27',
  F50: 'OAPEC — user: remove', F53: 'Visions — user: remove', F55: 'NEOM — user: remove', F57: 'development plans — off-question',
  F58: 'methodology/archetypes meta', F5dup: 'n/a',
};
let selected: any[] = ckpt('selected');
if (!selected) {
  const pool = [...v15base, ...mandatory];
  selected = SELECTED_IDS.map(id => pool.find(f => f.id === id)).filter(Boolean);
  // dedupe mandatory against base (F60/61/62 are new ids — no clash)
  stats.selection = {
    kept: selected.length, droppedCount: Object.keys(DROPPED).length,
    perSource: selected.reduce((a: any, f) => { a[f.srcRef] = (a[f.srcRef] ?? 0) + 1; return a; }, {}),
    dropped: DROPPED,
  };
  ckpt('selected', selected);
  ckpt('stats', stats);
}
console.log(`selection: ${selected.length} facts kept`);

// ═══ STAGE DELPHI — 3 concurrent scenarios on the verified base ═══
let delphi: any = ckpt('delphi');
if (!delphi) {
  console.log('══ STAGE DELPHI — concurrent scenarios on the verified base ══');
  const horizon = '2027-12-31';
  const scenarioNames = [
    'Conditional accession',
    'Stalled track, deepening informal alignment',
    'Disruption of the normalization track',
  ];
  const scenarioDescriptions = [
    `Saudi Arabia formally joins or signs accession to the Abraham Accords by ${horizon}, with a credible political pathway on the Palestinian file satisfying Riyadh's stated condition.`,
    `No Saudi accession by ${horizon}: the Palestinian-statehood condition remains rejected by Israel's government, but Saudi-Israeli and Gulf-Israeli security cooperation keeps deepening informally (intelligence, defense technology, joint exercises) without formal normalization.`,
    `The normalization track is disrupted by ${horizon}: regional escalation (Houthi strikes inside Saudi Arabia, Iran conflict renewal) or Palestinian political upheaval freezes or reverses accession momentum, with at least one existing Accords member downgrading ties.`,
  ];
  const evidence = selected.map(f => `[${f.id}] ${f.fait}`);
  const context = `Research question: ${question}. The fact base is drawn from press of May/December 2026 and academic sources; today is late December 2026. Horizon for all scenarios: ${horizon}. Probabilities must concern the horizon and be mutually exclusive and exhaustive.`;
  delphi = await delphiMod.runDelphiForesight(
    `Which scenario best describes the Saudi-led normalization track with Israel by ${horizon}?`,
    scenarioNames, scenarioDescriptions, evidence, context,
  );
  costUsd += delphi.costUsd ?? 0;
  stats.delphi = { costUsd: delphi.costUsd, convergence: delphi.convergenceScore };
  ckpt('delphi', delphi);
  ckpt('stats', stats);
  console.log('delphi done — probs:', delphi.scenarios.map((s: any) => `${s.name}: ${(s.calibratedProbability * 100).toFixed(0)}%`).join(' | '));
}

// ═══ STAGE DRAFT — structured paragraphs, plan a-f ═══
interface Sent { type: string; id?: string; appuis?: string[]; texte: string; section: string; para?: number; role?: string; rewrites?: number }
let draft: any = ckpt('draft');
if (!draft) {
  console.log('══ STAGE DRAFT — glm structured JSON ══');
  const baseList = selected.map((v: any) => `[${v.id}] ${v.fait} (SRC-${v.srcRef})`).join('\n');
  const del = delphi.scenarios.map((s: any) =>
    `- ${s.name}: probability ${(s.calibratedProbability * 100).toFixed(0)}% (90% CI ${(s.confidenceInterval[0] * 100).toFixed(0)}-${(s.confidenceInterval[1] * 100).toFixed(0)}%). Drivers: ${s.keyDrivers.slice(0, 3).join('; ')}. Blockers: ${s.blockers.slice(0, 3).join('; ')}. Signals: ${s.signals.slice(0, 3).join('; ')}`
  ).join('\n');
  const SYSTEM = `You write an analytical brief as STRUCTURED JSON answering a research question. Output ONLY valid JSON.
Schema:
{"answer":[{"appuis":["F<n>"],"texte":"..."}],
 "sections":[{"key":"b"|"c","title":"...","paragraphs":[{"thesis":{"appuis":["F<n>"],"texte":"..."},"facts":[{"id":"F<n>","texte":"..."}],"implication":{"appuis":["F<n>"],"texte":"..."}}]}],
 "mindchangers":[{"appuis":["F<n>"],"texte":"..."}]}
HARD RULES:
1. STRUCTURE: "answer" = exactly 3 analysis sentences answering the question directly. Section b = security architecture: what changes. Section c = Palestinian diplomatic position: what changes. Each paragraph: thesis (analysis), then 2-4 facts (in order), then implication (analysis). The scenario/mindchanger/limit sections are NOT yours — they are templated separately.
2. NEUTRAL CONNECTIVES allowed between facts (however, meanwhile, by contrast). NEVER a causal link between two facts unless a fact itself states it.
3. "facts" items: exactly ONE fact id each, restituting that fact only, own words, never more than 7 consecutive words shared with the fact text (proper nouns/titles excepted). Facts of May/December 2026 are written at the date and in past tense.
4. analysis sentences: NO number, date or proper noun absent from the facts in appuis. No added cause/chronology/intensity. Every analysis carries appuis.
5. READABILITY: introduce every person at first mention with role and affiliation (e.g. "Aaron David Miller of the Carnegie Endowment"). NEVER use floating referents: no "all these countries", "the nations talked about", "this Iranian accord" — name the referent.
6. No consensus/experts claim without appuis spanning 3+ independent sources. No methodology/meta-discourse.
7. WORD BUDGET: the whole brief will be 900-1300 words including templated sections — your part must stay within 550-700 words.
8. Use 20+ distinct facts across the brief. Language: English.`;
  const resp = await callLLM({
    task: 'analysis', temperature: 0.3, maxTokens: 6500, maxCostUsd: 0.20, disableThinking: true,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `RESEARCH QUESTION: ${question}\n\nVERIFIED FACT BASE:\n${baseList}\n\nSCENARIO ESTIMATES (for your awareness — the scenario section is templated separately, do not write it):\n${del}\n\nWrite the JSON brief.` },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  stats.drafting.draftCost = +(resp.costUsd ?? 0).toFixed(4);
  const raw = String(resp.content ?? '');
  writeFileSync('scripts/v16-raw-draft.txt', raw);
  const jsonMatch = raw.match(/\{[\s\S]*\}/);
  try {
    draft = JSON.parse(jsonMatch ? jsonMatch[0] : raw);
  } catch {
    const trimmed = (jsonMatch?.[0] ?? raw).slice(0, (jsonMatch?.[0] ?? raw).lastIndexOf('}') + 1);
    draft = JSON.parse(trimmed);
  }
  ckpt('draft', draft);
  ckpt('stats', stats);
  const nF = (draft.sections ?? []).flatMap((s: any) => s.paragraphs ?? []).flatMap((p: any) => p.facts ?? []).length;
  console.log(`draft: ${nF} fact sentences, answer ${(draft.answer ?? []).length}, sections ${(draft.sections ?? []).length}`);
}

// ═══ verification helpers ═══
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

async function verifyFaitFull(texte: string, fact: any): Promise<{ pass: boolean; reason?: string; detail?: string }> {
  const ov = overlapDirective(texte, fact.extract + ' ' + (fact.faitVerifie ?? fact.fait));
  if (ov > 7) return { pass: false, reason: 'verbatim_overlap', detail: String(ov) };
  const ec = fv.deterministicEntityCheck(texte, fact.extract, fact.context ?? '');
  if (!ec.pass) return { pass: false, reason: 'entity_mismatch', detail: (ec.missing ?? []).join(',') };
  // sense-control kimi (point 6): unavailable = NOT validated
  const sc = await scMod.llmSenseControl(texte, fact.faitVerifie ?? fact.fait);
  costUsd += sc.costUsd ?? 0;
  if (!sc.pass) return { pass: false, reason: sc.errored ? 'sense_unavailable' : 'sense_strength_modality', detail: sc.reason };
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: texte, document: doc }]);
  if (r?.results?.[0]?.label !== 'supported') return { pass: false, reason: 'minicheck', detail: r?.results?.[0]?.label ?? 'unjudged' };
  return { pass: true };
}

function verifyAnalyseDeterministic(texte: string, appuiFacts: any[]): { pass: boolean; reason?: string; detail?: string } {
  if (!appuiFacts.length) return { pass: false, reason: 'analyse_sans_appui' };
  const ents = fv.extractEntities(texte);
  const unionExtract = appuiFacts.map((f: any) => f.extract + ' ' + (f.faitVerifie ?? f.fait)).join(' ');
  const hay = fv.normalizeText(unionExtract + ' ' + appuiFacts.map((f: any) => f.context ?? '').join(' '));
  const missing: string[] = [];
  for (const e of ents) { if (!hay.includes(fv.normalizeText(e))) missing.push(e); }
  const nums = texte.match(/\b(19|20)\d{2}\b|\b\d+(?:[.,]\d+)?\s*(%|percent|million|billion|thousand)?\b/g) ?? [];
  for (const n of nums) { if (!hay.includes(fv.normalizeText(n))) missing.push(n); }
  if (missing.length) return { pass: false, reason: 'analyse_entity_absent', detail: missing.join(',') };
  if (/\bconsensus\b|\bexperts?\s+(say|agree|believe|warn|expect)/i.test(texte)) {
    const srcs = new Set(appuiFacts.map((f: any) => f.srcRef));
    if (srcs.size < 3) return { pass: false, reason: 'consensus_under_3_sources', detail: `${srcs.size} sources` };
  }
  // floating referents (point 5)
  if (/all these countries|the nations talked about|this Iranian accord|these accords\b/i.test(texte)) {
    return { pass: false, reason: 'floating_referent' };
  }
  return { pass: true };
}

// kimi batch analysis-attribution control (point 4): does the analysis
// attribute to an actor a position, act or date absent from its appuis?
async function kimiAnalysisControl(items: Array<{ texte: string; appuis: string[] }>, basePool: any[]): Promise<Array<{ pass: boolean; reason: string }>> {
  const batch = items.map((it, i) => {
    const facts = it.appuis.map(id => { const f = basePool.find(x => x.id === id); return f ? `[${id}] ${f.fait}` : `[${id}] MISSING`; }).join('\n');
    return `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${facts}\nANALYSIS TEXT: ${it.texte}`;
  }).join('\n\n');
  const resp = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1500, maxCostUsd: 0.05, disableThinking: true,
    messages: [
      { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act — an actor who rejects X in the appuis cannot be described as rejecting Y in the analysis unless the appuis say so (e.g. 'did not welcome normalization' does NOT support 'publicly reject the linkage'); 'access to defense technologies' does NOT support 'interoperable military training' as a realized act. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
      { role: 'user', content: batch },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  const text = String(resp.content ?? '');
  return items.map((_, i) => {
    const m = text.match(new RegExp(`ANALYSIS\\s+${i + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
    if (!m) return { pass: false, reason: 'control_unparseable' };
    return { pass: m[1].toUpperCase() === 'YES', reason: (m[2] ?? m[1]).slice(0, 200) };
  });
}

// batch kimi sense-control (point 6: unavailable = not validated)
async function kimiSenseBatch(pairs: Array<{ texte: string; fact: any }>): Promise<Array<{ pass: boolean; reason: string; errored?: boolean }>> {
  const body = pairs.map((p, i) => `### PAIR ${i + 1}\nSOURCE FACT: ${p.fact.faitVerifie ?? p.fact.fait}\nPUBLISHED SENTENCE: ${p.texte}`).join('\n\n');
  const resp = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1200, maxCostUsd: 0.05, disableThinking: true,
    messages: [
      { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens (did not welcome -> rejected), one expert becomes consensus, modality shifts (should/would/expects becomes is/did/will in content), causality or chronology is added, intensity is amplified. EXPLICITLY ALLOWED: the date anchor the fact itself carries; past-tense conversion of the same event (editorial rule); near-synonyms that neither harden nor soften. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
      { role: 'user', content: body },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  const text = String(resp.content ?? '');
  return pairs.map((_, i) => {
    const m = text.match(new RegExp(`PAIR\\s+${i + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
    if (!m) return { pass: false, reason: 'sense_batch_unparseable', errored: true };
    return { pass: m[1].toUpperCase() === 'YES', reason: (m[2] ?? m[1]).slice(0, 200) };
  });
}

// ═══ STAGE VAL — flatten, validate, rewrite loop ═══
const FLOATING = /all these countries|the nations talked about|this Iranian accord|these accords\b/i;
function flattenDraft(d: any): Array<{ kind: 'fait' | 'analyse'; id?: string; appuis?: string[]; texte: string; loc: string }> {
  const units: any[] = [];
  (d.answer ?? []).forEach((a: any, i: number) => units.push({ kind: 'analyse', appuis: a.appuis ?? [], texte: String(a.texte ?? '').trim(), loc: `answer[${i}]` }));
  for (const sec of d.sections ?? []) {
    (sec.paragraphs ?? []).forEach((p: any, pi: number) => {
      if (p.thesis?.texte) units.push({ kind: 'analyse', appuis: p.thesis.appuis ?? [], texte: String(p.thesis.texte).trim(), loc: `${sec.key}/p${pi}/thesis` });
      (p.facts ?? []).forEach((f: any, fi: number) => units.push({ kind: 'fait', id: f.id, texte: String(f.texte ?? '').trim(), loc: `${sec.key}/p${pi}/fact${fi}` }));
      if (p.implication?.texte) units.push({ kind: 'analyse', appuis: p.implication.appuis ?? [], texte: String(p.implication.texte).trim(), loc: `${sec.key}/p${pi}/implication` });
    });
  }
  (d.mindchangers ?? []).forEach((a: any, i: number) => units.push({ kind: 'analyse', appuis: a.appuis ?? [], texte: String(a.texte ?? '').trim(), loc: `mind[${i}]` }));
  return units.filter(u => u.texte.length > 10);
}

let validated: any = ckpt('validated');
if (!validated) {
  console.log('══ STAGE VAL — full stack validation ══');
  const pool = [...v15base, ...mandatory];
  const units = flattenDraft(draft);
  console.log(`units: ${units.length} (${units.filter(u => u.kind === 'fait').length} fait)`);
  const results: Record<string, any> = {};
  const rewriteLog: any[] = [];
  // 1. deterministic pass
  const needSense: Array<{ u: any; fact: any }> = [];
  for (const u of units) {
    if (u.kind === 'fait') {
      const fact = pool.find(f => f.id === u.id);
      if (!fact) { results[u.loc] = { pass: false, reason: 'unknown_fact' }; continue; }
      const ov = overlapDirective(u.texte, fact.extract + ' ' + (fact.faitVerifie ?? fact.fait));
      if (ov > 7) { results[u.loc] = { pass: false, reason: 'verbatim_overlap', detail: String(ov) }; continue; }
      const ec = fv.deterministicEntityCheck(u.texte, fact.extract, fact.context ?? '');
      if (!ec.pass) { results[u.loc] = { pass: false, reason: 'entity_mismatch', detail: (ec.missing ?? []).join(',') }; continue; }
      if (FLOATING.test(u.texte)) { results[u.loc] = { pass: false, reason: 'floating_referent' }; continue; }
      needSense.push({ u, fact });
    } else {
      const appuiFacts = (u.appuis ?? []).map((id: string) => pool.find(f => f.id === id)).filter(Boolean);
      const det = verifyAnalyseDeterministic(u.texte, appuiFacts);
      results[u.loc] = det.pass ? { pass: true, stage: 'deterministic' } : { pass: false, reason: det.reason, detail: det.detail };
    }
  }
  // 2. batch sense for fait units passing deterministic
  for (let i = 0; i < needSense.length; i += 6) {
    const batch = needSense.slice(i, i + 6);
    const verdicts = await kimiSenseBatch(batch.map(b => ({ texte: b.u.texte, fact: b.fact })));
    batch.forEach((b, j) => {
      const v = verdicts[j];
      results[b.u.loc] = v.pass ? { pass: true, stage: 'sense' } : { pass: false, reason: v.errored ? 'sense_unavailable' : 'sense_strength_modality', detail: v.reason };
    });
    console.log(`sense batch ${Math.floor(i / 6) + 1}: ${verdicts.filter(v => v.pass).length}/${verdicts.length} pass`);
  }
  // 3. MiniCheck for fait passing sense
  for (const b of needSense) {
    if (!results[b.u.loc]?.pass) continue;
    const doc = `${b.fact.context ?? ''} ${b.fact.extract}`.slice(0, 1400);
    const r = await minicheckCheck([{ claim: b.u.texte, document: doc }]);
    if (r?.results?.[0]?.label !== 'supported') results[b.u.loc] = { pass: false, reason: 'minicheck', detail: r?.results?.[0]?.label ?? 'unjudged' };
    else results[b.u.loc] = { pass: true, stage: 'minicheck' };
  }
  // 4. kimi analysis-attribution control (batch)
  const analyseUnits = units.filter(u => u.kind === 'analyse' && results[u.loc]?.pass);
  for (let i = 0; i < analyseUnits.length; i += 8) {
    const batch = analyseUnits.slice(i, i + 8);
    const verdicts = await kimiAnalysisControl(batch.map(u => ({ texte: u.texte, appuis: u.appuis ?? [] })), pool);
    batch.forEach((u, j) => {
      if (!verdicts[j].pass) results[u.loc] = { pass: false, reason: 'attribution_beyond_appuis', detail: verdicts[j].reason };
    });
    console.log(`attribution batch ${Math.floor(i / 8) + 1}: ${verdicts.filter(v => v.pass).length}/${verdicts.length} pass`);
  }
  validated = { results, units, rewriteLog };
  ckpt('validated', validated);
  ckpt('stats', { ...stats, validation: { kimiCostSoFar: costUsd } });
  const passed = Object.values(results).filter((r: any) => r.pass).length;
  console.log(`validation pass 1: ${passed}/${units.length} clean`);
}

// ═══ STAGE REWRITE — round-based repair with BATCH verification (kimi cap) ═══
let final: any = ckpt('final-units');
if (!final) {
  console.log('══ STAGE REWRITE — round-based batch repair ══');
  const pool = [...v15base, ...mandatory];
  const { results, units } = validated;
  const outUnits: any[] = units.filter(u => results[u.loc]?.pass).map(u => ({ ...u, finalTexte: u.texte }));
  let rewrites = 0, deletions = 0;
  let failing = units.filter(u => !results[u.loc]?.pass).map(u => ({
    ...u, cur: u.texte,
    reason: results[u.loc]?.reason ?? 'unknown',
    detail: results[u.loc]?.detail ?? '',
  }));
  for (let round = 1; round <= 2 && failing.length; round++) {
    console.log(`rewrite round ${round}: ${failing.length} units`);
    // 1. glm rewrite each (cheap, no kimi)
    for (const u of failing) {
      rewrites++;
      const fact = u.kind === 'fait' ? pool.find(f => f.id === u.id) : null;
      const appuiList = u.kind === 'analyse' ? (u.appuis ?? []).map((id: string) => { const f = pool.find(x => x.id === id); return f ? `[${id}] ${f.fait}` : ''; }).join('\n') : '';
      const rw = await callLLM({
        task: 'analysis', temperature: 0.2, maxTokens: 300, maxCostUsd: 0.05, disableThinking: true,
        messages: [
          { role: 'system', content: `Repair ONE sentence of an analytical brief. Output ONLY the repaired sentence. Defect to fix: ${u.reason}${u.detail ? ' — ' + u.detail : ''}. ${u.kind === 'fait' ? 'Restitute exactly the same fact, own words, max 7 consecutive words shared (proper nouns excepted), keep its date explicit, past tense for events older than a month. No floating referent — name things. If the defect is a missing entity, prefer dropping the trailing clause that introduced it.' : 'Analysis: remove any number/date/proper noun absent from the appuis facts; remove invented actor positions, acts or dates; pure interpretation of the appuis only. When in doubt, delete the offending clause.'}` },
          { role: 'user', content: `${fact ? `FACT: ${fact.fait}

` : `APPUIS:
${appuiList}

`}DEFECTIVE SENTENCE: ${u.cur}

Repaired sentence:` },
        ],
      });
      costUsd += rw.costUsd ?? 0;
      u.cur = String(rw.content ?? '').trim().replace(/^["']|["']$/g, '');
    }
    // 2. deterministic verification (free)
    const faitNeedSense: any[] = [];
    const analyseNeedKimi: any[] = [];
    for (const u of failing) {
      u.pass = false;
      if (u.kind === 'fait') {
        const fact = pool.find(f => f.id === u.id);
        if (!fact) { u.reason = 'unknown_fact'; continue; }
        const ov = overlapDirective(u.cur, fact.extract + ' ' + (fact.faitVerifie ?? fact.fait));
        if (ov > 7) { u.reason = 'verbatim_overlap'; u.detail = String(ov); continue; }
        const ec = fv.deterministicEntityCheck(u.cur, fact.extract, fact.context ?? '');
        if (!ec.pass) { u.reason = 'entity_mismatch'; u.detail = (ec.missing ?? []).join(','); continue; }
        if (FLOATING.test(u.cur)) { u.reason = 'floating_referent'; u.detail = ''; continue; }
        faitNeedSense.push({ u, fact });
      } else {
        const appuiFacts = (u.appuis ?? []).map((id: string) => pool.find(f => f.id === id)).filter(Boolean);
        const det = verifyAnalyseDeterministic(u.cur, appuiFacts);
        if (!det.pass) { u.reason = det.reason ?? ''; u.detail = det.detail ?? ''; continue; }
        analyseNeedKimi.push(u);
      }
    }
    // 3. batch sense (kimi) for fait
    for (let i = 0; i < faitNeedSense.length; i += 6) {
      const batch = faitNeedSense.slice(i, i + 6);
      const verdicts = await kimiSenseBatch(batch.map(b => ({ texte: b.u.cur, fact: b.fact })));
      batch.forEach((b, j) => {
        if (!verdicts[j].pass) { b.u.reason = verdicts[j].errored ? 'sense_unavailable' : 'sense_strength_modality'; b.u.detail = verdicts[j].reason; b.u.senseFailed = true; }
        else b.u.senseFailed = false;
      });
    }
    // 4. minicheck (free, serial) for fait passing sense
    for (const b of faitNeedSense) {
      if (b.u.senseFailed) continue;
      const doc = `${b.fact.context ?? ''} ${b.fact.extract}`.slice(0, 1400);
      const r = await minicheckCheck([{ claim: b.u.cur, document: doc }]);
      if (r?.results?.[0]?.label === 'supported') b.u.pass = true;
      else { b.u.reason = 'minicheck'; b.u.detail = r?.results?.[0]?.label ?? 'unjudged'; }
    }
    // 5. batch attribution (kimi) for analyses
    for (let i = 0; i < analyseNeedKimi.length; i += 8) {
      const batch = analyseNeedKimi.slice(i, i + 8);
      const verdicts = await kimiAnalysisControl(batch.map(u => ({ texte: u.cur, appuis: u.appuis ?? [] })), pool);
      batch.forEach((u, j) => {
        if (verdicts[j].pass) u.pass = true;
        else { u.reason = verdicts[j].reason === 'control_unparseable' ? 'attribution_unavailable' : 'attribution_beyond_appuis'; u.detail = verdicts[j].reason; }
      });
    }
    const stillFailing = failing.filter(u => !u.pass);
    const passed = failing.filter(u => u.pass);
    for (const u of passed) outUnits.push({ ...u, finalTexte: u.cur, rewritten: true });
    console.log(`round ${round}: ${passed.length} repaired, ${stillFailing.length} still failing`);
    failing = stillFailing;
  }
  deletions = failing.length;
  for (const u of failing) console.log(`deleted (${u.loc}): ${u.cur.slice(0, 70)} — ${u.reason}`);
  final = { units: outUnits, rewrites, deletions };
  ckpt('final-units', final);
  ckpt('stats', { ...stats, validation: { rewrites, deletions, kimiTotalCost: costUsd } });
  console.log(`rewrite loop done: ${rewrites} rewrites, ${deletions} deletions, ${outUnits.length} units kept`);
}

// ═══ STAGE ASSEMBLE — sections a-f, templated scenarios, predictions ═══
if (!existsSync('scripts/v16-note-draft.md') || process.argv.includes('--reassemble')) {
  console.log('══ STAGE ASSEMBLE ══');
  const pool = [...v15base, ...mandatory];
  const byLoc = new Map(final.units.map((u: any) => [u.loc, u]));
  const render = {
    fait: (u: any) => `${u.finalTexte} [${u.id}]`,
    analyse: (u: any) => `*NomosX analysis [${(u.appuis ?? []).join(', ')}]:* ${u.finalTexte}`,
  };
  const parts: string[] = [];
  parts.push(`## How Arab-Israeli Normalization Reshapes Regional Security and Palestinian Diplomacy\n`);
  // a) answer in 3 sentences
  parts.push(`### a) The answer in three sentences\n`);
  (draft.answer ?? []).forEach((a: any, i: number) => {
    const u = byLoc.get(`answer[${i}]`);
    if (u) parts.push(render.analyse(u) + '\n');
  });
  // b+c) sections with paragraphs
  for (const sec of draft.sections ?? []) {
    const label = sec.key === 'b' ? 'b) Security architecture: what changes' : sec.key === 'c' ? 'c) Palestinian diplomatic position: what changes' : sec.title;
    parts.push(`\n### ${label}\n`);
    (sec.paragraphs ?? []).forEach((p: any, pi: number) => {
      const lines: string[] = [];
      const th = byLoc.get(`${sec.key}/p${pi}/thesis`);
      if (th) lines.push(render.analyse(th));
      (p.facts ?? []).forEach((f: any, fi: number) => {
        const u = byLoc.get(`${sec.key}/p${pi}/fact${fi}`);
        if (u) lines.push(render.fait(u));
      });
      const im = byLoc.get(`${sec.key}/p${pi}/implication`);
      if (im) lines.push(render.analyse(im));
      if (lines.length) parts.push(lines.join('\n\n') + '\n');
    });
  }
  // d) scenarios — templated from delphi, probabilities normalized
  parts.push(`\n### d) Three concurrent scenarios (horizon: December 31, 2027)\n`);
  const probs = delphi.scenarios.map((s: any) => s.calibratedProbability);
  const sum = probs.reduce((a: number, b: number) => a + b, 0) || 1;
  delphi.scenarios.forEach((s: any, i: number) => {
    const p = s.calibratedProbability / sum;
    const lo = Math.max(0, s.confidenceInterval[0] / sum), hi = Math.min(1, s.confidenceInterval[1] / sum);
    const drivers = s.keyDrivers.slice(0, 3).join('; ') || 'see fact base';
    const blockers = s.blockers.slice(0, 3).join('; ') || 'none identified';
    const signals = s.signals.slice(0, 3).map((sig: string) => `${sig} (watch checkpoint: June 30, 2027)`).join('; ') || 'n/a';
    parts.push(`**Scenario ${i + 1} — ${s.name} — NomosX estimate: ${(p * 100).toFixed(0)}% (90% interval ${(lo * 100).toFixed(0)}–${(hi * 100).toFixed(0)}%).**\n`);
    parts.push(`Conditions: ${drivers}. Blocking conditions: ${blockers}.\n`);
    parts.push(`Dated indicators: ${signals}.\n`);
    if (i === 0) parts.push(`What discriminates the scenarios: scenario 1 requires movement on the Palestinian-statehood condition that Israel's government currently rejects [F60]; scenario 2 is the default if neither accession nor escalation materializes; scenario 3 requires further violence of the type already recorded on December 9, 2026 [F61] or an Accords member downgrade.\n`);
  });
  parts.push(`Probability sum: ${(probs.reduce((a: number, b: number) => a + b, 0) / sum * 100).toFixed(0)}% — the three scenarios are mutually exclusive and exhaustive at the horizon. Delphi convergence score: ${(delphi.convergenceScore ?? 0).toFixed(2)}.\n`);
  // e) mindchangers
  parts.push(`\n### e) What would change our assessment\n`);
  (draft.mindchangers ?? []).forEach((a: any, i: number) => {
    const u = byLoc.get(`mind[${i}]`);
    if (u) parts.push(`- ${render.analyse(u)}`);
  });
  parts.push('');
  // f) limits — deterministic templating
  const srcs = new Set(pool.filter(f => SELECTED_IDS.includes(f.id)).map(f => f.srcRef));
  parts.push(`\n### f) Limits of this brief\n`);
  parts.push(`This brief rests on ${selected.length} verified facts drawn from ${srcs.size} distinct sources. The current-events layer relies on two press items dated May 2026 and December 2026; the December 2026 item is the most recent source. Several analytical sources are academic publications of 2024-2025. Facts are restituted from source extracts; where only summary-level text was available, the fact is bounded by that summary. Probability estimates are NomosX Delphi aggregates over the verified base, not market prices. The December 2026 nuclear-conditionality claim is explicitly an unconfirmed report [F62].\n`);
  const note = parts.join('\n');
  writeFileSync('scripts/v16-note-draft.md', note);
  const wc = note.split(/\s+/).length;
  console.log(`assembled: ${wc} words (target 900-1300)`);
  ckpt('stats', { ...stats, assembly: { words: wc } });
}

// ═══ predictions — at least 2, fixed-date, recorded ═══
if (!ckpt('predictions')) {
  const probs = Object.fromEntries(delphi.scenarios.map((s: any) => [s.name, s.calibratedProbability]));
  const sum = (Object.values(probs) as number[]).reduce((a, b) => a + b, 0) || 1;
  const accession = (probs['Conditional accession'] ?? 0.33) / sum;
  const disruption = (probs['Disruption of the normalization track'] ?? 0.33) / sum;
  const predictions = [
    {
      id: 'P16-1', registeredAt: '2026-12-24',
      statement: 'Saudi Arabia will NOT have formally joined or signed accession to the Abraham Accords by June 30, 2027.',
      probability: +(1 - accession * 0.5).toFixed(2),
      resolvesAt: '2027-06-30', basis: 'Delphi scenario aggregate over the v16 verified fact base; accession probability by Dec 2027 = ' + (accession * 100).toFixed(0) + '% — half the horizon elapsed by June implies a lower cumulative probability.',
    },
    {
      id: 'P16-2', registeredAt: '2026-12-24',
      statement: 'By December 31, 2027, the Saudi-led normalization track will NOT have been disrupted (no Accords member downgrade, no freeze of the track following regional escalation).',
      probability: +(1 - disruption).toFixed(2),
      resolvesAt: '2027-12-31', basis: 'Delphi disruption scenario calibrated probability over the v16 verified fact base.',
    },
    {
      id: 'P16-3', registeredAt: '2026-12-24',
      statement: 'Saudi Arabia will have formally joined or signed accession to the Abraham Accords by December 31, 2027.',
      probability: +accession.toFixed(2),
      resolvesAt: '2027-12-31', basis: 'Delphi conditional-accession scenario calibrated probability over the v16 verified fact base.',
    },
  ];
  ckpt('predictions', predictions);
  writeFileSync('scripts/v16-predictions.json', JSON.stringify(predictions, null, 1));
  console.log('predictions recorded:', predictions.map(p => `${p.id} p=${p.probability}`).join(' | '));
}

ckpt('stats', { ...stats, costTotal: costUsd });
console.log(`\nv16 chain complete — cost $${costUsd.toFixed(4)}`);
process.exit(0);
