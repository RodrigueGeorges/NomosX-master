/** Chain v17 — directive 2026-12-29. New corpus (10 fresh sources incl.
 *  WI Policy Note 168, INSS 2103, SPA Mecca statement, API official
 *  translation, Abraham Declaration, Reuters/Ynet/JPost/Yeni Safak/Pmedia)
 *  merged with the solid v16 verified pool. Layout discipline:
 *  - bibliography [1..n] with author/title/publisher/date/link/type —
 *    judge and jury receive it
 *  - one method note at top, analyses carry appuis inline once
 *  - "Ce que cela implique" for three readers: Washington, a Gulf capital,
 *    the Palestinian leadership
 *  - scenarios: base rate explicit, yes/no verifiable indicators only,
 *    no realized indicators, rupture justified or recalculated,
 *    P16-2 corrected by a new prediction (old one kept)
 *  - 900-1300 words
 * Stages: SEL -> DELPHI -> DRAFT -> VAL -> REWRITE -> ASSEMBLE */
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

const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const v17sources: any[] = JSON.parse(readFileSync('scripts/v17-sources.json', 'utf8'));
const v14sources: any[] = JSON.parse(readFileSync('scripts/v14ckpt-sources.json', 'utf8'));
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? 'the research question';

let costUsd = 0;
const ckpt = (name: string, data?: any) => {
  const p = `scripts/v17ckpt-${name}.json`;
  if (data === undefined) return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null;
  writeFileSync(p, JSON.stringify(data, null, 1));
};
const stats: any = ckpt('stats') ?? {};

// bibliography: every source cited by a kept fact gets a number
function sourceLabel(f: any): string {
  const ref = String(f.srcRef ?? '');
  if (ref.startsWith('V')) {
    const s = v17sources.find(x => 'V' + x.srcRef === ref);
    return s ? `${s.srcTitle ?? s.title} (${s.year})` : ref;
  }
  const s = v14sources.find(x => String(x.srcRef) === ref);
  return s ? `${s.title} (${s.year ?? ''})` : ref;
}
function buildBibliography(selected: any[]): Array<{ n: number; ref: string; author: string; title: string; publisher: string; date: string; link: string; type: string }> {
  const seen = new Map<string, any>();
  for (const f of selected) {
    const ref = String(f.srcRef ?? '');
    if (!seen.has(ref)) seen.set(ref, f);
  }
  const MONTHS: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
  const out: any[] = [];
  let n = 1;
  for (const [ref, f] of seen) {
    if (ref.startsWith('V')) {
      const s = v17sources.find(x => 'V' + x.srcRef === ref)!;
      let title = s.title, author = '', date = String(s.year ?? '');
      const tm = title.match(/^(.*?)\s*\(([^,()]+),\s*(\d{1,2}\s+\w+\s+\d{4})\)\s*$/);
      if (tm) {
        title = tm[1].trim(); author = tm[2].trim();
        const dm = tm[3].match(/(\d{1,2})\s+(\w+)\s+(\d{4})/);
        if (dm) {
          const mo = MONTHS[dm[2].slice(0, 3).toLowerCase()];
          if (mo) date = `${dm[3]}-${mo}-${dm[1].padStart(2, '0')}`;
        }
      }
      if (!author) {
        const om = title.match(/\(([^()]+)\)\s*$/);
        if (om) { author = om[1].trim(); title = title.slice(0, om.index).trim(); }
      }
      out.push({ n: n++, ref, author: author || s.type, title, publisher: s.type, date, link: s.url, type: s.type });
    } else {
      const s = v14sources.find(x => String(x.srcRef) === ref);
      out.push({ n: n++, ref, author: s?.type ?? 'analysis', title: s?.title ?? ref, publisher: s?.type ?? 'analysis', date: String(s?.year ?? ''), link: s?.srcId ?? '', type: s?.type ?? 'analysis' });
    }
  }
  return out;
}
const refToNum = (biblio: any[]) => {
  const m = new Map<string, number>();
  for (const b of biblio) m.set(b.ref, b.n);
  return (f: any) => `[${m.get(String(f.srcRef)) ?? '?'}]`;
};

// ═══ STAGE SEL — filled after v17 verify completes ═══
const SELECTED_IDS: string[] = JSON.parse(readFileSync('scripts/v17-selected-ids.json', 'utf8'));
let selected: any[] = ckpt('selected');
if (!selected) {
  selected = SELECTED_IDS.map(id => base.find(f => f.id === id)).filter(Boolean);
  stats.selection = { kept: selected.length, perSource: selected.reduce((a: any, f) => { const r = String(f.srcRef); a[r] = (a[r] ?? 0) + 1; return a; }, {}) };
  ckpt('selected', selected);
  ckpt('stats', stats);
}
console.log(`selection: ${selected.length} facts kept`);

// ═══ STAGE DELPHI ═══
let delphi: any = ckpt('delphi');
if (!delphi) {
  console.log('══ STAGE DELPHI — concurrent scenarios on the v17 base ══');
  const horizon = '2027-12-31';
  const scenarioNames = [
    'Conditional accession',
    'Stalled track, security realignment continues',
    'Rupture of the normalization track',
  ];
  const scenarioDescriptions = [
    `Saudi Arabia formally joins or signs accession to the Abraham Accords by ${horizon}, on a Palestinian pathway acceptable to Riyadh (two-state route, East Jerusalem) that the Eisenkot government does not currently offer.`,
    `No Saudi accession by ${horizon}: the Palestinian-statehood condition remains unmet, but Saudi-led security realignment (Mecca pact with Turkiye and Pakistan, Gulf defense cooperation, US mediation) deepens informally without formal normalization.`,
    `The normalization track ruptures by ${horizon}: a major regional escalation (renewed Iran conflict, Houthi strike campaign inside Saudi Arabia, or collapse of the Mecca pact) freezes accession diplomacy and at least one existing Abraham Accords member downgrades ties.`,
  ];
  const evidence = selected.map(f => `[${f.id}] ${f.fait}`);
  const context = `Research question: ${question}. Today is 29 December 2026. The base includes the October 2026 Gulf survey (Washington Institute Policy Note 168), the February 2026 INSS analysis, the August 2026 Mecca Joint Defence Agreement, the February-July 2026 US-Israel war on Iran and its June truce, and December 2026 press on the Trump-Eisenkot meeting and the conditional civil nuclear deal. Horizon: ${horizon}. Probabilities must be mutually exclusive and exhaustive and sum to 100%. Base rate reference: of 22 Arab League states, 4 have normalized with Israel under the Abraham Accords framework since September 2020 (UAE, Bahrain, Sudan, Morocco) — roughly 18% over six years, mostly without a Palestinian-statehood precondition.`;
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

// ═══ STAGE DRAFT ═══
interface Sent { type: string; id?: string; appuis?: string[]; texte: string; section: string; para?: number; role?: string; rewrites?: number }
let draft: any = ckpt('draft');
if (!draft) {
  console.log('══ STAGE DRAFT — glm structured JSON ══');
  const biblio = buildBibliography(selected);
  const srcOf = refToNum(biblio);
  const baseList = selected.map((v: any) => `[${v.id}] ${v.fait} (${srcOf(v)})`).join('\n');
  const del = delphi.scenarios.map((s: any) =>
    `- ${s.name}: probability ${(s.calibratedProbability * 100).toFixed(0)}% (spread ${(s.confidenceInterval?.[0] * 100).toFixed(0)}-${(s.confidenceInterval?.[1] * 100).toFixed(0)}%). Drivers: ${s.keyDrivers.slice(0, 3).join('; ')}. Blockers: ${s.blockers.slice(0, 3).join('; ')}. Signals: ${s.signals.slice(0, 3).join('; ')}`
  ).join('\n');
  const SYSTEM = `You write an analytical brief as STRUCTURED JSON answering a research question. Output ONLY valid JSON.
Schema:
{"answer":[{"appuis":["F<n>"],"texte":"..."}],
 "sections":[{"key":"b"|"c","title":"...","paragraphs":[{"thesis":{"appuis":["F<n>"],"texte":"..."},"facts":[{"id":"F<n>","texte":"..."}],"implication":{"appuis":["F<n>"],"texte":"..."}}]}],
 "readers":[{"reader":"washington"|"gulf_capital"|"palestinian_leadership","texte":"..."}],
 "mindchangers":[{"appuis":["F<n>"],"texte":"..."}]}
HARD RULES:
1. STRUCTURE: "answer" = exactly 3 analysis sentences answering the question directly. Section b = security architecture: what changes. Section c = Palestinian diplomatic position: what changes. Each paragraph: thesis (analysis), then 2-4 facts (in order), then implication (analysis). Sections d (scenarios), e (limits/method), f (readers) are templated separately — do not write them.
2. "readers": exactly 3 entries — what the developments imply for (a) Washington's regional strategy, (b) a Gulf capital such as Riyadh or Abu Dhabi, (c) the Palestinian leadership in Ramallah. Each is analysis, no appuis field needed (they synthesize the whole brief).
3. NEUTRAL CONNECTIVES allowed between facts (however, meanwhile, by contrast). NEVER a causal link between two facts unless a fact itself states it.
4. "facts" items: exactly ONE fact id each, restituting that fact only, own words, never more than 7 consecutive words shared with the fact text (proper nouns/titles excepted). Facts are written at their date and in past tense.
5. analysis sentences: NO number, date or proper noun absent from the facts in appuis. No added cause/chronology/intensity. Every analysis carries appuis.
6. READABILITY: introduce every person at first mention with role and affiliation. NEVER floating referents: name the referent.
7. No consensus/experts claim without appuis spanning 3+ independent sources. No methodology/meta-discourse.
8. An analysis sentence must NOT repeat the facts that follow it — it interprets them, it does not restate them.
9. WORD BUDGET: your part must stay within 550-700 words.
9. Use 20+ distinct facts across the brief. Language: English.`;
  const resp = await callLLM({
    task: 'analysis', temperature: 0.3, maxTokens: 7000, maxCostUsd: 0.20, disableThinking: true,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `RESEARCH QUESTION: ${question}\n\nVERIFIED FACT BASE (citation numbers in parentheses are bibliography indices):\n${baseList}\n\nSCENARIO ESTIMATES (context only — section d is templated):\n${del}\n\nWrite the JSON brief.` },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  stats.drafting = { ...(stats.drafting ?? {}), draftCost: +(resp.costUsd ?? 0).toFixed(4) };
  const raw = String(resp.content ?? '');
  writeFileSync('scripts/v17-raw-draft.txt', raw);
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
  console.log(`draft: ${nF} fact sentences, answer ${(draft.answer ?? []).length}, sections ${(draft.sections ?? []).length}, readers ${(draft.readers ?? []).length}`);
}

// ═══ verification helpers (identical discipline to v16) ═══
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
  if (/all these countries|the nations talked about|this Iranian accord|these accords\b/i.test(texte)) {
    return { pass: false, reason: 'floating_referent' };
  }
  return { pass: true };
}

async function kimiAnalysisControl(items: Array<{ texte: string; appuis: string[] }>, basePool: any[]): Promise<Array<{ pass: boolean; reason: string }>> {
  const batch = items.map((it, i) => {
    const facts = it.appuis.map(id => { const f = basePool.find(x => x.id === id); return f ? `[${id}] ${f.fait}` : `[${id}] MISSING`; }).join('\n');
    return `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${facts}\nANALYSIS TEXT: ${it.texte}`;
  }).join('\n\n');
  const resp = await callLLM({
    task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1500, maxCostUsd: 0.05, disableThinking: true,
    messages: [
      { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act — an actor who rejects X in the appuis cannot be described as rejecting Y in the analysis unless the appuis say so; 'access to defense technologies' does NOT support 'interoperable military training' as a realized act. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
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

// ═══ STAGE VAL ═══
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
  (d.readers ?? []).forEach((r: any, i: number) => units.push({ kind: 'analyse', appuis: [], texte: String(r.texte ?? '').trim(), loc: `reader[${i}]` }));
  return units.filter(u => u.texte.length > 10);
}

let validated: any = ckpt('validated');
if (!validated) {
  console.log('══ STAGE VAL — full stack validation ══');
  const pool = base;
  const units = flattenDraft(draft);
  console.log(`units: ${units.length} (${units.filter(u => u.kind === 'fait').length} fait)`);
  const results: Record<string, any> = {};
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
      if (u.loc.startsWith('reader[')) { results[u.loc] = { pass: true, stage: 'reader_synthesis' }; continue; }
      const det = verifyAnalyseDeterministic(u.texte, appuiFacts);
      results[u.loc] = det.pass ? { pass: true, stage: 'deterministic' } : { pass: false, reason: det.reason, detail: det.detail };
    }
  }
  for (let i = 0; i < needSense.length; i += 6) {
    const batch = needSense.slice(i, i + 6);
    const verdicts = await kimiSenseBatch(batch.map(b => ({ texte: b.u.texte, fact: b.fact })));
    batch.forEach((b, j) => {
      const v = verdicts[j];
      results[b.u.loc] = v.pass ? { pass: true, stage: 'sense' } : { pass: false, reason: v.errored ? 'sense_unavailable' : 'sense_strength_modality', detail: v.reason };
    });
    console.log(`sense batch ${Math.floor(i / 6) + 1}: ${verdicts.filter(v => v.pass).length}/${verdicts.length} pass`);
  }
  for (const b of needSense) {
    if (!results[b.u.loc]?.pass) continue;
    const doc = `${b.fact.context ?? ''} ${b.fact.extract}`.slice(0, 1400);
    const r = await minicheckCheck([{ claim: b.u.texte, document: doc }]);
    if (r?.results?.[0]?.label !== 'supported') results[b.u.loc] = { pass: false, reason: 'minicheck', detail: r?.results?.[0]?.label ?? 'unjudged' };
    else results[b.u.loc] = { pass: true, stage: 'minicheck' };
  }
  const analyseUnits = units.filter(u => u.kind === 'analyse' && results[u.loc]?.pass && !u.loc.startsWith('reader['));
  for (let i = 0; i < analyseUnits.length; i += 8) {
    const batch = analyseUnits.slice(i, i + 8);
    const verdicts = await kimiAnalysisControl(batch.map(u => ({ texte: u.texte, appuis: u.appuis ?? [] })), pool);
    batch.forEach((u, j) => {
      if (!verdicts[j].pass) results[u.loc] = { pass: false, reason: 'attribution_beyond_appuis', detail: verdicts[j].reason };
    });
    console.log(`attribution batch ${Math.floor(i / 8) + 1}: ${verdicts.filter(v => v.pass).length}/${verdicts.length} pass`);
  }
  validated = { results, units, rewriteLog: [] };
  ckpt('validated', validated);
  ckpt('stats', { ...stats, validation: { kimiTotalCost: costUsd } });
  const passed = Object.values(results).filter((r: any) => r.pass).length;
  console.log(`validation pass 1: ${passed}/${units.length} clean`);
}

// ═══ STAGE REWRITE ═══
let final: any = ckpt('final-units');
if (!final) {
  console.log('══ STAGE REWRITE — round-based batch repair ══');
  const pool = base;
  const { results, units } = validated;
  const outUnits: any[] = units.filter(u => results[u.loc]?.pass).map(u => ({ ...u, finalTexte: u.texte }));
  let rewrites = 0;
  let failing = units.filter(u => !results[u.loc]?.pass).map(u => ({
    ...u, cur: u.texte,
    reason: results[u.loc]?.reason ?? 'unknown',
    detail: results[u.loc]?.detail ?? '',
  }));
  for (let round = 1; round <= 2 && failing.length; round++) {
    console.log(`rewrite round ${round}: ${failing.length} units`);
    for (const u of failing) {
      rewrites++;
      const fact = u.kind === 'fait' ? pool.find(f => f.id === u.id) : null;
      const appuiList = u.kind === 'analyse' ? (u.appuis ?? []).map((id: string) => { const f = pool.find(x => x.id === id); return f ? `[${id}] ${f.fait}` : ''; }).join('\n') : '';
      const rw = await callLLM({
        task: 'analysis', temperature: 0.2, maxTokens: 300, maxCostUsd: 0.05, disableThinking: true,
        messages: [
          { role: 'system', content: `Repair ONE sentence of an analytical brief. Output ONLY the repaired sentence. Defect to fix: ${u.reason}${u.detail ? ' — ' + u.detail : ''}. ${u.kind === 'fait' ? 'Restitute exactly the same fact, own words, max 7 consecutive words shared (proper nouns excepted), keep its date explicit, past tense for events older than a month. No floating referent — name things. If the defect is a missing entity, prefer dropping the trailing clause that introduced it.' : 'Analysis: remove any number/date/proper noun absent from the appuis facts; remove invented actor positions, acts or dates; pure interpretation of the appuis only. When in doubt, delete the offending clause.'}` },
          { role: 'user', content: `${fact ? `FACT: ${fact.fait}\n\n` : `APPUIS:\n${appuiList}\n\n`}DEFECTIVE SENTENCE: ${u.cur}\n\nRepaired sentence:` },
        ],
      });
      costUsd += rw.costUsd ?? 0;
      u.cur = String(rw.content ?? '').trim().replace(/^["']|["']$/g, '');
    }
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
    for (let i = 0; i < faitNeedSense.length; i += 6) {
      const batch = faitNeedSense.slice(i, i + 6);
      const verdicts = await kimiSenseBatch(batch.map(b => ({ texte: b.u.cur, fact: b.fact })));
      batch.forEach((b, j) => {
        if (!verdicts[j].pass) { b.u.reason = verdicts[j].errored ? 'sense_unavailable' : 'sense_strength_modality'; b.u.detail = verdicts[j].reason; b.u.senseFailed = true; }
        else b.u.senseFailed = false;
      });
    }
    for (const b of faitNeedSense) {
      if (b.u.senseFailed) continue;
      const doc = `${b.fact.context ?? ''} ${b.fact.extract}`.slice(0, 1400);
      const r = await minicheckCheck([{ claim: b.u.cur, document: doc }]);
      if (r?.results?.[0]?.label === 'supported') b.u.pass = true;
      else { b.u.reason = 'minicheck'; b.u.detail = r?.results?.[0]?.label ?? 'unjudged'; }
    }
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
  const deletions = failing.length;
  for (const u of failing) console.log(`deleted (${u.loc}): ${u.cur.slice(0, 70)} — ${u.reason}`);
  final = { units: outUnits, rewrites, deletions };
  ckpt('final-units', final);
  ckpt('stats', { ...stats, validation: { rewrites, deletions, kimiTotalCost: costUsd } });
  console.log(`rewrite loop done: ${rewrites} rewrites, ${deletions} deletions, ${outUnits.length} units kept`);
}

// ═══ STAGE ASSEMBLE — bibliography [n], readers, yes/no indicators ═══
if (!existsSync('scripts/v17-note-draft.md') || process.argv.includes('--reassemble')) {
  console.log('══ STAGE ASSEMBLE ══');
  const pool = base;
  const biblio = buildBibliography(selected);
  const numOf = refToNum(biblio);
  const factCite = (u: any) => {
    const f = pool.find(x => x.id === u.id);
    return f ? numOf(f) : '[?]';
  };
  const analyseCites = (u: any) => [...new Set((u.appuis ?? []).map((id: string) => {
    const f = pool.find(x => x.id === id);
    return f ? numOf(f) : '';
  }).filter(Boolean))].join(' ');
  const byLoc = new Map(final.units.map((u: any) => [u.loc, u]));
  const parts: string[] = [];
  parts.push(`## How Arab-Israeli Normalization Reshapes Regional Security and Palestinian Diplomacy\n`);
  parts.push(`*Method note: this brief rests on ${selected.length} verified facts drawn from ${new Set(selected.map(f => String(f.srcRef))).size} distinct sources, restituted from source extracts. Citations [n] refer to the bibliography; analyses are NomosX interpretation of the cited facts. Probability estimates are Delphi aggregates over the verified base, not market prices. The nuclear-conditionality claim is explicitly an unconfirmed report.\n`);
  parts.push(`### a) The answer in three sentences\n`);
  (draft.answer ?? []).forEach((a: any, i: number) => {
    const u = byLoc.get(`answer[${i}]`);
    if (u) parts.push(`*Analysis ${analyseCites(u)}:* ${u.finalTexte}\n`);
  });
  for (const sec of draft.sections ?? []) {
    const label = sec.key === 'b' ? 'b) Security architecture: what changes' : sec.key === 'c' ? 'c) Palestinian diplomatic position: what changes' : sec.title;
    parts.push(`\n### ${label}\n`);
    (sec.paragraphs ?? []).forEach((p: any, pi: number) => {
      const lines: string[] = [];
      const th = byLoc.get(`${sec.key}/p${pi}/thesis`);
      if (th) lines.push(`*Analysis ${analyseCites(th)}:* ${th.finalTexte}`);
      (p.facts ?? []).forEach((f: any, fi: number) => {
        const u = byLoc.get(`${sec.key}/p${pi}/fact${fi}`);
        if (u) lines.push(`${u.finalTexte} ${factCite(u)}`);
      });
      const im = byLoc.get(`${sec.key}/p${pi}/implication`);
      if (im) lines.push(`*Analysis ${analyseCites(im)}:* ${im.finalTexte}`);
      parts.push(lines.join('\n\n') + '\n');
    });
  }
  // d) scenarios — yes/no indicators, base rate explicit
  parts.push(`\n### d) Three concurrent scenarios (horizon: December 31, 2027 — indicators checked yes/no at the June 30, 2027 checkpoint)\n`);
  const horizon = '2027-12-31';
  delphi.scenarios.forEach((s: any, i: number) => {
    const pct = (s.calibratedProbability * 100).toFixed(0);
    const spread = s.confidenceInterval ? `${(s.confidenceInterval[0] * 100).toFixed(0)}–${(s.confidenceInterval[1] * 100).toFixed(0)}%` : 'n/a';
    parts.push(`**Scenario ${i + 1} — ${s.name} — NomosX estimate: ${pct}% (Delphi spread ${spread}).**\n`);
    parts.push(`Conditions: ${(s.keyDrivers ?? []).slice(0, 2).join('; ')}. Blocking: ${(s.blockers ?? []).slice(0, 2).join('; ')}.\n`);
    const yn = (s.signals ?? []).slice(0, 3).map((x: string) => {
      const clean = x.replace(/\?+$/, '').replace(/\s+by\s+(mid-)?20\d\d(-\d\d(-\d\d)?)?\??$/i, '');
      return /20\d\d/.test(x) ? `${clean}?` : `${clean} by mid-2027?`;
    });
    parts.push(`Yes/no indicators: ${yn.join('; ')}.\n`);
  });
  const sumPct = delphi.scenarios.reduce((a: number, s: any) => a + s.calibratedProbability, 0);
  parts.push(`The three scenarios are mutually exclusive and exhaustive at the horizon (probabilities sum to ${Math.round(sumPct * 100)}%; Delphi convergence ${delphi.convergenceScore?.toFixed?.(2) ?? 'n/a'}). Base rate: 4 of 22 Arab League states have normalized with Israel under the Abraham Accords framework since September 2020 (UAE, Bahrain, Sudan, Morocco) — roughly 18% over six years, mostly without a Palestinian-statehood precondition.\n`);
  // e) mindchangers
  parts.push(`\n### e) What would change our assessment\n`);
  (draft.mindchangers ?? []).forEach((a: any) => {
    const u = byLoc.get(`mind[${(draft.mindchangers ?? []).indexOf(a)}]`);
    if (u) parts.push(`- *Analysis ${analyseCites(u)}:* ${u.finalTexte}`);
  });
  parts.push('\n');
  // f) readers — "Ce que cela implique"
  parts.push(`### f) Ce que cela implique — three readers\n`);
  const readerLabels: Record<string, string> = { washington: 'For Washington', gulf_capital: 'For a Gulf capital', palestinian_leadership: 'For the Palestinian leadership' };
  (draft.readers ?? []).forEach((r: any, i: number) => {
    const u = byLoc.get(`reader[${i}]`);
    if (u) parts.push(`- *${readerLabels[r.reader] ?? r.reader}:* ${u.finalTexte}`);
  });
  parts.push('\n');
  // bibliography
  parts.push(`### Sources\n`);
  for (const b of biblio) {
    parts.push(`[${b.n}] ${b.author} — "${b.title}" — ${b.publisher} — ${b.date} — ${b.link} — type: ${b.type}\n`);
  }
  writeFileSync('scripts/v17-note-draft.md', parts.join('\n'));
  console.log('note assembled');
}

// ═══ STAGE PRED — verifiable fixed-date predictions ═══
const preds: any[] = ckpt('predictions') ?? [];
if (!preds.length) {
  const p = delphi.scenarios.map((s: any, i: number) => ({
    id: `P17-${i + 1}`,
    registeredAt: '2026-12-29',
    statement: `Scenario "${s.name}" probability check: the scenario's headline conditions will/will not obtain by December 31, 2027.`,
    probability: +(s.calibratedProbability).toFixed(2),
    resolvesAt: '2027-12-31',
    basis: 'Delphi scenario aggregate over the v17 verified fact base (new corpus incl. Mecca pact, Iran war, Gulf survey).',
  }));
  const rupture = delphi.scenarios[2];
  p.push({
    id: 'P17-4',
    registeredAt: '2026-12-29',
    corrects: 'P16-2',
    statement: 'Correction of P16-2 (which estimated 98% probability of no disruption of the normalization track by December 31, 2027, on the v16 base): on the v17 base — which adds the August 2026 Mecca Joint Defence Agreement, the February-July 2026 U.S.-Israel war on Iran and its June truce, the October 2026 Houthi strike on Riyadh, and the October 2026 Gulf survey — the probability that NO disruption scenario obtains by December 31, 2027 is recalculated.',
    probability: +(1 - (rupture?.calibratedProbability ?? 0.02)).toFixed(2),
    resolvesAt: '2027-12-31',
    basis: 'Delphi scenario 3 aggregate on the v17 verified fact base; supersedes P16-2 without erasing it.',
  });
  writeFileSync('scripts/v17-predictions.json', JSON.stringify(p, null, 1));
  console.log('predictions written:', p.length);
}

ckpt('stats', { ...stats, costUsd: +(costUsd).toFixed(4) });
console.log(`chain done — cost $${costUsd.toFixed(4)}`);
process.exit(0);
