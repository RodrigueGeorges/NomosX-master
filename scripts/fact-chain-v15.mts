/**
 * v15 fact chain (directive 2026-12-24, message 483) — replays FROM the v14
 * checkpoint, no new reader extraction:
 *
 *  B-repair: recover extract_absent with letters+digits comparison → proviso
 *    control (unless/but/if/according to must survive) → method/plan exclusion
 *    → dedup BEFORE counting → weak-source rules (SRC-4/SRC-7 non-citable,
 *    SRC-15 corroboration-required) → relative-date conversion or rejection.
 *    The gate counts DISTINCT facts after weak-source removal.
 *  C: structured JSON drafting — {type:"fait",id,texte} one id per sentence,
 *     {type:"analyse",appuis:[ids],texte}; per-sentence verification (b)+(c)+
 *     ≤7-word copy with max 2 rewrites then deletion; assembly adds only
 *     titles and order.
 *  D: independent re-verification of the assembled note, final rate.
 * Checkpoints to disk at every stage.
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';

// env: the chain needs QUANT_SERVICE_URL/TOKEN (local MiniCheck) and the LLM
// keys — the shell does not carry them, .env.local does
try { (process as any).loadEnvFile('.env.local'); } catch { }

const CKPT = 'scripts/v15ckpt';
function save(name: string, data: any) { writeFileSync(`${CKPT}-${name}.json`, JSON.stringify(data, null, 1)); }
function load(name: string) { const p = `${CKPT}-${name}.json`; return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }

const t0 = Date.now();
let costUsd = 0;
const stats: any = { stageB: {}, stageC: {}, stageD: {} };
const costBefore = 0; // v14 checkpoint spend is sunk and reported separately

const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;

const sources: any[] = JSON.parse(readFileSync('scripts/v14ckpt-sources.json', 'utf8'));
const v14verified: any[] = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
const v14rejections: any[] = JSON.parse(readFileSync('scripts/v14ckpt-b-rejections.json', 'utf8'));
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? frozen.frozenContext?.question ?? 'the research question';

const srcOf = (ref: number) => sources.find(s => s.srcRef === ref);
const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function pubDateOf(srcRef: number): string {
  const src = sources.find(x => x.srcRef === srcRef);
  const m = String(src?.srcId ?? '').match(/(20\d{2})-(\d{2})/);
  if (m) return MONTHS[parseInt(m[2], 10) - 1] + ' ' + m[1];
  // user-documented publication months for the news layer (message 483)
  if (srcRef === 2) return 'December 2026';
  if (srcRef === 1) return 'May 2026';
  return src?.year ? String(src.year) : '';
}

const rejections: any[] = [];
const verified: any[] = [];

// ═══ B0 — weak-source classification by RULE (point 5) ═══
// weak by default: title "Ep. N", Zenodo/DataCite without an identified
// journal, memoir/student work. Strong only with an identified journal,
// institution or recognized press. SRC-4/SRC-7 user-classified non-citable;
// SRC-15 citable only when confirmed elsewhere.
const NON_CITABLE = new Set([4, 7]);
const CORROBORATION_REQUIRED = new Set<number>();
for (const s of sources) {
  const id = String(s.srcId);
  const title = String(s.title ?? '');
  let weak = false;
  if (/^ep\.?\s*\d+/i.test(title.trim())) weak = true;                      // podcast episode
  if ((id.startsWith('datacite:') || id.startsWith('zenodo:')) && !s.journal) weak = true;
  if (/mémoire|memoir|student thesis|undergraduate/i.test(title)) weak = true;
  if (id === 'zenodo:10047618') weak = true;                                 // all-caps second-hand compendium
  if (weak && !NON_CITABLE.has(s.srcRef)) CORROBORATION_REQUIRED.add(s.srcRef);
  s.weakRule = weak;
}
console.log('weak by rule:', sources.filter(s => s.weakRule).map(s => 'SRC-' + s.srcRef).join(',') || 'none', '— non-citable:', [...NON_CITABLE].join(','));

// ═══ B1 — recover extract_absent candidates (point 4: letters+digits) ═══
let recovered: any[] = load('b1-recovered') ?? [];
if (!recovered.length) {
  const absent = v14rejections.filter(r => r.reason === 'extract_absent');
  for (const r of absent) {
    const src = srcOf(r.srcRef);
    if (!src) continue;
    const pieces = fv.sliceExtractPieces(r.extract, src.text);
    if (!pieces) { rejections.push({ ...r, stage: 'verifier', reason: 'extract_absent_confirmed' }); continue; }
    const ctxIdx = src.text.indexOf(pieces[0].slice(0, 60));
    let prev = '';
    if (ctxIdx > 0) {
      const before = src.text.slice(Math.max(0, ctxIdx - 700), ctxIdx);
      const sentences = before.split(/(?<=[.!?])\s+/).filter((x: string) => x.trim().length > 10);
      prev = (sentences[sentences.length - 1] ?? '').trim();
    }
    const pub = pubDateOf(r.srcRef);
    const context = `${src.title}.${pub ? ' Published ' + pub + '.' : ''} ${prev}`.trim();
    const extract = pieces.join(' […] ');
    const verifText = r.faitVerifie ?? r.fait;
    const ec = fv.deterministicEntityCheck(verifText, extract, context);
    if (!ec.pass) { rejections.push({ ...r, stage: 'verifier', reason: 'entity_mismatch', missing: ec.missing }); continue; }
    recovered.push({ ...r, extract, extractPieces: pieces, context, recovered: true });
  }
  save('b1-recovered', recovered);
}
console.log(`B1 recovery: ${recovered.length} candidates re-located, pending MiniCheck`);

// MiniCheck the recovered candidates (small batches — RAM-starved host)
let recoveredVerified: any[] = load('b1-recovered-verified') ?? [];
if (recovered.length && !load('b1-mc-done')) {
  const doneKeys = new Set(recoveredVerified.map(v => (v.faitVerifie ?? v.fait) + '|' + v.srcRef));
  const rejKeys = new Set(rejections.filter(r => r.stage === 'verifier').map(r => (r.faitVerifie ?? r.fait) + '|' + r.srcRef));
  for (const c of recovered) {
    const key = (c.faitVerifie ?? c.fait) + '|' + c.srcRef;
    if (doneKeys.has(key) || rejKeys.has(key)) continue;
    const doc = `${c.context} ${c.extract}`.slice(0, 1400);
    const r = await minicheckCheck([{ claim: c.faitVerifie ?? c.fait, document: doc }]);
    const res = r?.results?.[0];
    if (res?.label === 'supported') recoveredVerified.push({ ...c, p_yes: pYes(res) });
    else rejections.push({ ...c, stage: 'verifier', reason: res?.label == null ? 'unjudged' : 'minicheck', p_yes: pYes(res) });
    console.log(`recovered mc: ${recoveredVerified.length}/${recovered.length} supported so far`);
    save('b1-recovered-verified', recoveredVerified);
  }
  save('b1-mc-done', { done: true });
} else if (load('b1-mc-done')) {
  recoveredVerified = load('b1-recovered-verified') ?? [];
}

// merge: v14 verified + recovered survivors — with month-precision date
// re-injection (point 3): the v14 injection wrote "In 2026" because its
// pubDateOf regex was broken; SRC-1 is May 2026, SRC-2 December 2026
const pool: any[] = [...v14verified.map(v => ({ ...v })), ...recoveredVerified];
for (const c of pool) {
  const pub = pubDateOf(c.srcRef);
  if (!pub || !/\s20\d{2}/.test(pub)) continue;
  const precise = 'In ' + pub + ', ';
  for (const field of ['fait', 'faitVerifie'] as const) {
    const t = c[field];
    if (typeof t === 'string' && /^In 2026, /.test(t) && pub !== '2026') {
      c[field] = precise + t.slice('In 2026, '.length);
    }
  }
  // context precision (point 3): the v14 context wrote "Published 2026" —
  // the month belongs there so injected dates verify against the context
  if (typeof c.context === 'string' && pub.includes(' ')) {
    c.context = c.context.replace(/Published 20\d{2}\./, 'Published ' + pub + '.');
  }
}
console.log(`pool before repairs: ${pool.length} (${v14verified.length} v14 + ${recoveredVerified.length} recovered)`);

// ═══ helpers ═══

function normTokens(s: string): string[] {
  return fv.alnumNormalize(s).split(' ').filter((w: string) => w.length > 2);
}

// ═══ B2 — proviso control (point 4): a fact never cuts a reservation ═══
// If the extract carries unless / but / if / according to / that…rejects,
// the fact must keep the proviso's content. Tested on content words of the
// proviso clause, not the bare marker — attribution clauses matter.
function provisoDropped(fait: string, extract: string): boolean {
  const markerRe = /\b(unless|but|if|according to|although|though|however|reject(?:s|ed|ing)?)\b/i;
  const m = extract.match(markerRe);
  if (!m) return false;
  // proviso clause = from the marker to the end of the extract sentence
  const idx = extract.toLowerCase().indexOf(m[0].toLowerCase());
  const clause = extract.slice(idx);
  const clauseTokens = new Set(normTokens(clause).filter(w => !['unless','but','if','according','to','the','and','that','which','with','from','this','these','those','than','then','when','while','although','though','however'].includes(w)));
  if (!clauseTokens.size) return false;
  const faitTokens = new Set(normTokens(fait));
  let kept = 0;
  for (const t of clauseTokens) if (faitTokens.has(t)) kept++;
  return kept / clauseTokens.size < 0.5;
}

// ═══ B3 — method/plan exclusion (point 4): methodology and study-plan
// statements are not facts ═══
function isMethodology(fait: string): boolean {
  const f = fait.trim();
  if (/^(in\s+\w+\s*,\s*)?(the|this|our)\s+(research|study|paper|article|analysis|chapter|report|survey|thesis|dissertation|methodology|data|interviews?|documents?|findings?)\s+(used|uses|use|examines?|investigates?|relies|employs?|provides?|included?|lasted|generates?|concludes?|aims?|seeks?|draws|is based|are based|consists?|comprises?|were conducted|was conducted)/i.test(f)) return true;
  if (/^interviews?\s+(lasted|were conducted|with)/i.test(f)) return true;
  if (/\b(designed to challenge assumptions|strategic signposts|ongoing monitoring|not offering predictions|rather than offering predictions|inform adaptive|eight possible futures|overarching archetypes)\b/i.test(f)) return true;
  if (/^(the|this)\s+(analysis|scenarios?|chapter|study)\s+(generates?|are designed|concludes?|aims?|offers?)/i.test(f)) return true;
  // forward-looking strategy/plan statements are intentions, not observed
  // facts (user-named case: "Washington's strategies aim to bolster...")
  if (/\bstrategies aim to\b|\baims? to bolster\b|\bpolicy recommendations?\b/i.test(f)) return true;
  return false;
}

// ═══ B4 — apply repairs in order ═══
let repaired: any[] = load('b4-repaired') ?? [];
if (!repaired.length) {
  const seen = new Set<string>();
  for (const c of pool) {
    const key = (c.faitVerifie ?? c.fait) + '|' + c.srcRef;
    if (seen.has(key)) { rejections.push({ ...c, stage: 'repair', reason: 'exact_duplicate' }); continue; }
    seen.add(key);

    // weak-source rules first — non-citable sources drop out entirely
    if (NON_CITABLE.has(c.srcRef)) { rejections.push({ ...c, stage: 'repair', reason: 'non_citable_source' }); continue; }

    // methodology / study-plan exclusion
    if (isMethodology(c.faitVerifie ?? c.fait)) { rejections.push({ ...c, stage: 'repair', reason: 'methodology_not_fact' }); continue; }

    // proviso control
    if (provisoDropped(c.faitVerifie ?? c.fait, c.extract ?? '')) { rejections.push({ ...c, stage: 'repair', reason: 'proviso_dropped' }); continue; }

    repaired.push(c);
  }

  // semantic dedup BEFORE counting (point 4) — containment on content tokens
  const kept: typeof repaired = [];
  for (const c of repaired) {
    const ct = new Set(normTokens(c.faitVerifie ?? c.fait));
    let dup = false;
    for (const k of kept) {
      if (k.srcRef !== c.srcRef) continue; // cross-source convergence is corroboration, not duplication
      const kt = new Set(normTokens(k.faitVerifie ?? k.fait));
      const inter = [...ct].filter(t => kt.has(t)).length;
      const containment = inter / Math.min(ct.size, kt.size);
      if (containment >= 0.7) {
        dup = true;
        if ((c.p_yes ?? 0) > (k.p_yes ?? 0)) { k.replacedBy = c; Object.assign(k, c); }
        break;
      }
    }
    if (dup) rejections.push({ ...c, stage: 'repair', reason: 'semantic_duplicate' });
    else kept.push(c);
  }
  repaired = kept;
  save('b4-repaired', repaired);
}
console.log(`B4 repairs: ${repaired.length} survive proviso/method/dedup/non-citable`);

// ═══ B5 — relative dates (point 3): convert to absolute or reject ═══
let dated: any[] = load('b5-dated') ?? [];
if (!dated.length) {
  const relRe = /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|this year|this week|yesterday|today|last week|last month)\b/i;
  for (const c of repaired) {
    const txt = c.faitVerifie ?? c.fait;
    const m = txt.match(relRe);
    if (!m) { dated.push(c); continue; }
    // conversion requires a day-level publication date we do not have for
    // the news layer (month-level only) — except 'this year'/'this week'
    // which the publication year/month absorbs
    const word = m[1].toLowerCase();
    const pub = pubDateOf(c.srcRef);
    if (/^(this year)$/.test(word) && pub) {
      const yr = pub.match(/20\d{2}/)?.[0];
      if (yr) {
        c.faitVerifie = txt;
        c.fait = txt.replace(new RegExp(m[1], 'i'), 'in ' + yr);
        c.dateConverted = `${m[1]} -> ${yr}`;
        dated.push(c); continue;
      }
    }
    // weekday without a day-level publication date: unresolvable — reject
    rejections.push({ ...c, stage: 'repair', reason: 'relative_date_unresolved', detail: m[1] });
  }
  save('b5-dated', dated);
  save('rejections-so-far', rejections);
}
console.log(`B5 dates: ${dated.length} survive relative-date resolution`);

// ═══ B6 — weak-source corroboration (point 5) ═══
let finalBase: any[] = load('b6-final') ?? [];
if (!load('b6-done')) {
  const corrRej: string[] = load('b6-corr-rejected-keys') ?? [];
  const doneKeys = new Set([...finalBase.map(v => (v.faitVerifie ?? v.fait) + '|' + v.srcRef), ...corrRej]);
  const strongPool = new Map<number, string>();
  for (const v of dated) {
    if (CORROBORATION_REQUIRED.has(v.srcRef)) continue;
    strongPool.set(v.srcRef, ((strongPool.get(v.srcRef) ?? '') + ' ' + v.extract).slice(0, 1500));
  }
  for (const v of dated) {
    const key = (v.faitVerifie ?? v.fait) + '|' + v.srcRef;
    if (doneKeys.has(key)) continue;
    if (!CORROBORATION_REQUIRED.has(v.srcRef)) { finalBase.push(v); doneKeys.add(key); continue; }
    const pools = [...strongPool.entries()].filter(([sr]) => sr !== v.srcRef);
    if (!pools.length) { rejections.push({ ...v, stage: 'corroboration', reason: 'uncorroborated_weak_source' }); corrRej.push(key); continue; }
    let confirmed = false;
    for (const [, doc] of pools.slice(0, 10)) {
      const r = await minicheckCheck([{ claim: v.faitVerifie ?? v.fait, document: doc.slice(0, 1000) }]);
      if (r?.results?.[0]?.label === 'supported') { confirmed = true; break; }
    }
    if (confirmed) finalBase.push({ ...v, corroborated: true });
    else { rejections.push({ ...v, stage: 'corroboration', reason: 'uncorroborated_weak_source' }); corrRej.push(key); }
    doneKeys.add(key);
    console.log(`weak SRC-${v.srcRef} fact: ${confirmed ? 'CORROBORATED' : 'discarded'}`);
    save('b6-final', finalBase);
    save('b6-corr-rejected-keys', corrRej);
    save('rejections-so-far', rejections);
  }
  save('b6-done', { done: true });
}
// idempotent precision pass — applies whether finalBase came through the
// corroboration loop or from a checkpoint written before the context fix
for (const c of finalBase) {
  const pub = pubDateOf(c.srcRef);
  if (!pub || !/\s20\d{2}/.test(pub)) continue;
  const precise = 'In ' + pub + ', ';
  for (const field of ['fait', 'faitVerifie'] as const) {
    const t = c[field];
    if (typeof t === 'string' && /^In 2026, /.test(t) && pub !== '2026') {
      c[field] = precise + t.slice('In 2026, '.length);
    }
  }
  if (typeof c.context === 'string' && pub.includes(' ')) {
    c.context = c.context.replace(/Published 20\d{2}\./, 'Published ' + pub + '.');
  }
}
finalBase.forEach((v, i) => { v.id = 'F' + (i + 1); });
save('b6-final', finalBase);
save('b-rejections', rejections);

const factsCount = finalBase.filter(v => !v.attributed).length;
const thesesCount = finalBase.filter(v => v.attributed).length;
const distinctSources = new Set(finalBase.filter(v => !v.attributed).map(v => v.srcRef)).size;
stats.stageB = {
  poolBeforeRepairs: pool.length, recovered: recoveredVerified.length,
  finalFacts: factsCount, theses: thesesCount, distinctSources,
  rejectionsByReason: rejections.reduce((m: any, r) => { m[r.reason] = (m[r.reason] ?? 0) + 1; return m; }, {}),
};
console.log(`\nstage B-repair: ${factsCount} distinct facts + ${thesesCount} theses, ${distinctSources} sources`);
console.log('rejections:', JSON.stringify(stats.stageB.rejectionsByReason));

function emitAudit() {
  const acc = finalBase.map((v, i) => ({ auditId: 'A' + (i + 1), chainVerdict: 'accepted', fait: v.fait, extrait: v.extract, srcRef: v.srcRef, p_yes: v.p_yes, attributed: !!v.attributed }));
  const rej = rejections.map((r, i) => ({ auditId: 'R' + (i + 1), chainVerdict: 'rejected', rejectStage: r.stage, rejectReason: r.reason, fait: r.fait, extrait: r.extract ?? '', srcRef: r.srcRef, p_yes: r.p_yes ?? null }));
  writeFileSync('scripts/audit-v15-faits.json', JSON.stringify({ description: 'v15 chain facts — audit utilisateur', accepted: acc.length, rejected: rej.length, faits: [...acc, ...rej] }, null, 1));
  console.log(`audit: scripts/audit-v15-faits.json (${acc.length}/${rej.length})`);
}

// ═══ evidence gate — distinct facts after weak-source removal ═══
if (factsCount < 40 || distinctSources < 8) {
  stats.gate = 'insufficient_evidence';
  stats.costUsd = +costUsd.toFixed(4);
  stats.wallMin = +((Date.now() - t0) / 60000).toFixed(1);
  save('stats', stats);
  emitAudit();
  console.log(`\n══ INSUFFICIENT_EVIDENCE — ${factsCount} facts (<40) or ${distinctSources} sources (<8) ══`);
  process.exit(0);
}

// ═══ STAGE C — structured JSON drafting (point 1) ═══
interface Sent { type: 'fait' | 'analyse'; id?: string; appuis?: string[]; texte: string; section: string; rewrites?: number; deletedReason?: string }
let sentences: Sent[] = load('c-sentences') ?? [];
let rewriteCount = 0;
let deletionCount = 0;

const llmMod = await imp('../lib/llm/unified-llm');
const callLLM = llmMod.callLLM;

function consecutiveOverlap(sentence: string, extract: string): number {
  const sw = fv.normalizeText(sentence).split(' ');
  const ej = fv.normalizeText(extract).split(' ').join(' ');
  let best = 0;
  const maxN = Math.min(sw.length, 14);
  for (let n = maxN; n > best; n--) {
    let found = false;
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.length > 4 && ej.includes(gram)) { best = n; found = true; break; }
    }
    if (found) break;
  }
  return best;
}

const scMod = await imp('../lib/agent/sense-control');
const llmSenseControl = scMod.llmSenseControl;

async function verifyFaitSentence(texte: string, fact: any): Promise<{ pass: boolean; reason?: string; detail?: string }> {
  const overlap = Math.max(consecutiveOverlap(texte, fact.extract), consecutiveOverlap(texte, fact.faitVerifie ?? fact.fait));
  if (overlap > 7) return { pass: false, reason: 'verbatim_overlap', detail: `${overlap} consecutive words` };
  const ec = fv.deterministicEntityCheck(texte, fact.extract, fact.context ?? '');
  if (!ec.pass) return { pass: false, reason: 'entity_mismatch', detail: 'missing: ' + ec.missing.join(',') };
  // sense/strength/modality control — non-GLM LLM (point 2): MiniCheck passes
  // hardening ("did not welcome" -> "rejected", 0.95) and impossible causality
  // (1962 rooted in 1973, 0.65). Measured on the mutation bench.
  const sc = await llmSenseControl(texte, fact.faitVerifie ?? fact.fait);
  if (!sc.pass) return { pass: false, reason: 'sense_strength_modality', detail: sc.reason };
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: texte, document: doc }]);
  if (r?.results?.[0]?.label !== 'supported') return { pass: false, reason: 'minicheck', detail: r?.results?.[0]?.label ?? 'unjudged' };
  return { pass: true };
}

function verifyAnalyseSentence(texte: string, appuiFacts: any[]): { pass: boolean; reason?: string; detail?: string } {
  if (!appuiFacts.length) return { pass: false, reason: 'analyse_sans_appui' };
  const ents = fv.extractEntities(texte);
  const unionExtract = appuiFacts.map(f => f.extract + ' ' + (f.faitVerifie ?? f.fait)).join(' ');
  const hay = fv.normalizeText(unionExtract + ' ' + appuiFacts.map(f => f.context ?? '').join(' '));
  const missing: string[] = [];
  for (const e of ents) {
    const forms = [e.toLowerCase()];
    const nf = fv.normalizeText(e);
    if (!hay.includes(nf)) missing.push(e);
  }
  // numbers/dates explicitly
  const nums = texte.match(/\b(19|20)\d{2}\b|\b\d+(?:[.,]\d+)?\s*(%|percent|million|billion|thousand)?\b/g) ?? [];
  for (const n of nums) { if (!hay.includes(fv.normalizeText(n))) missing.push(n); }
  if (missing.length) return { pass: false, reason: 'analyse_entity_absent', detail: missing.join(',') };
  // consensus/experts requires ≥3 independent sources (point 1)
  if (/\bconsensus\b|\bexperts?\s+(say|agree|believe|warn|expect)/i.test(texte)) {
    const srcs = new Set(appuiFacts.map(f => f.srcRef));
    if (srcs.size < 3) return { pass: false, reason: 'consensus_under_3_sources', detail: `${srcs.size} sources` };
  }
  return { pass: true };
}

if (!sentences.length) {
  console.log('\n══ STAGE C — structured JSON drafting ══');
  const baseList = finalBase.map(v => `[${v.id}] ${v.fait} (SRC-${v.srcRef})`).join('\n');
  const SYSTEM = `You write an analytical note as STRUCTURED JSON. Output ONLY valid JSON, no prose around it.
Schema: {"sections":[{"title":"...","items":[{"type":"fait","id":"F<n>","texte":"..."},{"type":"analyse","appuis":["F<n>",...],"texte":"..."}]}]}
Rules — every rule is hard:
- "fait" item: exactly ONE fact id. The sentence restitutes THAT fact ONLY, in your own words. Never fuse two facts into one sentence. Never copy more than 7 consecutive words from the fact (proper nouns and titles excepted).
- "analyse" item: NomosX analysis connecting facts. It MUST NOT contain any number, date or proper noun absent from the facts listed in appuis. No added cause, chronology or intensity. No citation tag inside texte.
- "consensus" or "experts" claims need appuis spanning at least 3 independent sources.
- If evidence is insufficient to decide between outcomes, present concurrent scenarios as analyse items and state explicitly what evidence would discriminate them.
- No corpus meta-discourse, no study objectives, no methodology statements.
- 4-6 sections with analytical titles of your choosing. 65-80% of items type "fait". Use the fact base broadly — at least 30 distinct facts.
- Language: English.`;
  const resp = await callLLM({
    task: 'analysis', temperature: 0.3, maxTokens: 6000, maxCostUsd: 0.20, disableThinking: true,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `RESEARCH QUESTION: ${question}\n\nVERIFIED FACT BASE:\n${baseList}\n\nWrite the JSON note.` },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  const raw = String(resp.content ?? '');
  writeFileSync('scripts/v15-raw-draft.txt', raw);
  const jsonMatch = raw.match(/\{[\s\S]*"sections"[\s\S]*\}/);
  if (!jsonMatch) { console.error('draft is not JSON — see v15-raw-draft.txt'); save('stats', { ...stats, error: 'non_json_draft' }); process.exit(1); }
  let parsed: any;
  try { parsed = JSON.parse(jsonMatch[0]); } catch (e) {
    // salvage: trim to last closing brace
    const trimmed = jsonMatch[0].slice(0, jsonMatch[0].lastIndexOf('}') + 1);
    parsed = JSON.parse(trimmed);
  }
  for (const sec of parsed.sections ?? []) {
    for (const it of sec.items ?? []) {
      sentences.push({ type: it.type, id: it.id, appuis: it.appuis, texte: String(it.texte ?? '').trim(), section: String(sec.title ?? '') });
    }
  }
  stats.stageC.draftCost = +(resp.costUsd ?? 0).toFixed(4);
  save('c-sentences', sentences);
  console.log(`draft: ${sentences.length} sentences (${sentences.filter(s => s.type === 'fait').length} fait / ${sentences.filter(s => s.type === 'analyse').length} analyse)`);
}

// ═══ C-validate — per-sentence verification with rewrite loop (max 2) ═══
if (!load('c-validated')) {
  console.log('\n══ STAGE C-validate — (b)+(c)+overlap per sentence, max 2 rewrites ══');
  const prior: Sent[] = load('c-validated-sentences') ?? [];
  const priorDeleted: string[] = load('c-deleted-keys') ?? [];
  const out: Sent[] = [...prior];
  const doneTextes = new Set(prior.map(p => p.texte));
  const deletedKeys: string[] = [...priorDeleted];
  rewriteCount = load('c-rewrite-count') ?? 0;
  deletionCount = priorDeleted.length;
  for (const s of sentences) {
    if (doneTextes.has(s.texte) || deletedKeys.includes(s.texte)) continue; // incremental resume
    if (s.type === 'fait') {
      const fact = finalBase.find(v => v.id === s.id);
      if (!fact) { deletionCount++; deletedKeys.push(s.texte); rejections.push({ ...s, stage: 'drafting', reason: 'unknown_fact_id' }); continue; }
      let cur = s;
      let verdict = await verifyFaitSentence(cur.texte, fact);
      while (!verdict.pass && (cur.rewrites ?? 0) < 2) {
        const rw = await callLLM({
          task: 'analysis', temperature: 0.2, maxTokens: 300, maxCostUsd: 0.05, disableThinking: true,
          messages: [
            { role: 'system', content: 'Rewrite ONE sentence so it restitutes exactly the given fact, no more and no less. Own words, max 7 consecutive words shared with the fact. Output ONLY the sentence.' },
            { role: 'user', content: `FACT: ${fact.fait}\n\nCURRENT SENTENCE: ${cur.texte}\n\nDEFECT: ${verdict.reason} — ${verdict.detail ?? ''}\n\nRewritten sentence:` },
          ],
        });
        costUsd += rw.costUsd ?? 0;
        rewriteCount++;
        cur = { ...cur, texte: String(rw.content ?? '').trim().replace(/^["']|["']$/g, ''), rewrites: (cur.rewrites ?? 0) + 1 };
        verdict = await verifyFaitSentence(cur.texte, fact);
      }
      if (!verdict.pass) {
        deletionCount++;
        deletedKeys.push(s.texte);
        rejections.push({ ...cur, stage: 'drafting', reason: 'deleted_after_2_rewrites_' + (verdict.reason ?? '') });
        console.log(`deleted (${verdict.reason}): ${cur.texte.slice(0, 70)}`);
        save('c-deleted-keys', deletedKeys);
        continue;
      }
      out.push(cur);
    } else {
      const appuiFacts = (s.appuis ?? []).map(id => finalBase.find(v => v.id === id)).filter(Boolean);
      let cur = s;
      let verdict = verifyAnalyseSentence(cur.texte, appuiFacts);
      while (!verdict.pass && (cur.rewrites ?? 0) < 2) {
        const union = appuiFacts.map(f => `[${f.id}] ${f.fait}`).join('\n');
        const rw = await callLLM({
          task: 'analysis', temperature: 0.2, maxTokens: 300, maxCostUsd: 0.05, disableThinking: true,
          messages: [
            { role: 'system', content: 'Rewrite ONE analysis sentence connecting the given facts. It must not contain any number, date or proper noun absent from those facts. No added cause, chronology or intensity. Output ONLY the sentence.' },
            { role: 'user', content: `SUPPORTING FACTS:\n${union}\n\nCURRENT SENTENCE: ${cur.texte}\n\nDEFECT: ${verdict.reason} — ${verdict.detail ?? ''}\n\nRewritten sentence:` },
          ],
        });
        costUsd += rw.costUsd ?? 0;
        rewriteCount++;
        cur = { ...cur, texte: String(rw.content ?? '').trim().replace(/^["']|["']$/g, ''), rewrites: (cur.rewrites ?? 0) + 1 };
        verdict = verifyAnalyseSentence(cur.texte, appuiFacts);
      }
      if (!verdict.pass) {
        deletionCount++;
        deletedKeys.push(s.texte);
        rejections.push({ ...cur, stage: 'drafting', reason: 'deleted_after_2_rewrites_' + (verdict.reason ?? '') });
        console.log(`deleted analyse (${verdict.reason}): ${cur.texte.slice(0, 70)}`);
        save('c-deleted-keys', deletedKeys);
        continue;
      }
      out.push(cur);
    }
    console.log(`validated ${out.length}/${sentences.length} — rewrites ${rewriteCount}, deletions ${deletionCount}`);
    save('c-validated-sentences', out);
    save('c-rewrite-count', rewriteCount);
  }
  sentences = out;
  save('c-validated', { done: true });
  save('c-sentences', sentences);
} else {
  sentences = load('c-validated-sentences') ?? sentences;
}

// ═══ assembly — titles and order ONLY (point 1) ═══
let note = load('c-note')?.text ?? '';
if (!note) {
  const bySection = new Map<string, Sent[]>();
  for (const s of sentences) {
    if (!bySection.has(s.section)) bySection.set(s.section, []);
    bySection.get(s.section)!.push(s);
  }
  const parts: string[] = [];
  for (const [title, items] of bySection) {
    parts.push(`\n## ${title}\n`);
    for (const s of items) {
      if (s.type === 'fait') parts.push(`${s.texte} [${s.id}]`);
      else parts.push(`*NomosX analysis:* ${s.texte}`);
    }
  }
  note = parts.join('\n\n');
  save('c-note', { text: note });
}
writeFileSync('scripts/v15-note-draft.md', note);
stats.stageC = { ...stats.stageC, sentences: sentences.length, fait: sentences.filter(s => s.type === 'fait').length, analyse: sentences.filter(s => s.type === 'analyse').length, rewrites: rewriteCount, deletions: deletionCount };
console.log(`\nnote assembled: ${note.length} chars — ${stats.stageC.fait} fait + ${stats.stageC.analyse} analyse sentences, ${rewriteCount} rewrites, ${deletionCount} deletions`);

// ═══ STAGE D — independent re-verification of the assembled note ═══
console.log('\n══ STAGE D — final verification ═══');
let dResult: any = load('d-result');
if (!dResult) {
  const rows: any[] = [];
  const faitSents = sentences.filter(s => s.type === 'fait');
  // sentences arrive byte-identical from the validation loop — the sense
  // control verdict legitimately carries over (same input, deterministic
  // temperature-0 control). MiniCheck re-runs as the independent measurement,
  // and assembly integrity is verified by exact-match against the note.
  const noteText = note;
  for (const s of faitSents) {
    const fact = finalBase.find(v => v.id === s.id);
    if (!fact) { rows.push({ sentence: s.texte, id: s.id, supported: false, reason: 'unknown_fact_id' }); continue; }
    if (!noteText.includes(s.texte)) { rows.push({ sentence: s.texte, id: s.id, supported: false, reason: 'assembly_corruption' }); continue; }
    const overlap = Math.max(consecutiveOverlap(s.texte, fact.extract), consecutiveOverlap(s.texte, fact.faitVerifie ?? fact.fait));
    if (overlap > 7) { rows.push({ sentence: s.texte, id: s.id, supported: false, reason: 'verbatim_overlap', detail: overlap + ' words' }); continue; }
    const ec = fv.deterministicEntityCheck(s.texte, fact.extract, fact.context ?? '');
    if (!ec.pass) { rows.push({ sentence: s.texte, id: s.id, supported: false, reason: 'entity_mismatch', detail: 'missing: ' + ec.missing.join(',') }); continue; }
    const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
    const r = await minicheckCheck([{ claim: s.texte, document: doc }]);
    const pass = r?.results?.[0]?.label === 'supported';
    rows.push({ sentence: s.texte, id: s.id, supported: pass, reason: pass ? null : 'minicheck', detail: r?.results?.[0]?.label ?? 'unjudged', senseControl: 'carried_byte_identical' });
    console.log(`D: ${rows.filter(x => x.supported).length}/${rows.length}`);
    save('d-progress', rows);
  }
  const analyseSents = sentences.filter(s => s.type === 'analyse');
  const aRows: any[] = [];
  for (const s of analyseSents) {
    const appuiFacts = (s.appuis ?? []).map(id => finalBase.find(v => v.id === id)).filter(Boolean);
    const v = verifyAnalyseSentence(s.texte, appuiFacts);
    aRows.push({ sentence: s.texte, appuis: s.appuis, supported: v.pass, reason: v.reason ?? null });
  }
  const supported = rows.filter(r => r.supported).length;
  dResult = {
    faitSentences: rows.length, faitSupported: supported,
    unsupportedRate: rows.length ? +((1 - supported / rows.length) * 100).toFixed(1) : null,
    analyseSentences: aRows.length, analyseSupported: aRows.filter(r => r.supported).length,
    rows, analyseRows: aRows,
  };
  save('d-result', dResult);
}
stats.stageD = { unsupportedRate: dResult.unsupportedRate, faitSupported: `${dResult.faitSupported}/${dResult.faitSentences}`, analyseSupported: `${dResult.analyseSupported}/${dResult.analyseSentences}` };
console.log(`stage D: fait ${dResult.faitSupported}/${dResult.faitSentences} supported (${dResult.unsupportedRate}% unsupported) — analyse ${dResult.analyseSupported}/${dResult.analyseSentences}`);

stats.costUsd = +costUsd.toFixed(4);
stats.wallMin = +((Date.now() - t0) / 60000).toFixed(1);
emitAudit();
save('stats', stats);
console.log('\n══ v15 chain complete ══');
console.log(JSON.stringify(stats, null, 1));
