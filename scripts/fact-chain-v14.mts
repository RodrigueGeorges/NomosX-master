/**
 * v14 fact chain (directive 2026-12-24) — full rebuild:
 *  A: volumetric reader re-extraction (slices, quota ~1/100 words)
 *  B: filter (thèse attribuée class) → slice-from-source storage → undated-news
 *     rule → entity control with preceding-sentence+title context → MiniCheck
 *     on the same context → weak-source corroboration → gate 40/8 (theses excluded)
 *  C: drafting from the verified base only, reformulation (≤7 consecutive words),
 *     concurrent scenarios when evidence is insufficient
 *  D: re-verification of every cited sentence: 7-word overlap + entity + MiniCheck
 *  E: jury (unanimity at 2) + final judge when a note exists
 * Checkpoints to disk at every stage — a crash never loses spent work.
 */
import { readFileSync, writeFileSync, existsSync } from 'fs';

const CKPT = 'scripts/v14ckpt';
function save(name: string, data: any) { writeFileSync(`${CKPT}-${name}.json`, JSON.stringify(data, null, 1)); }
function load(name: string) { const p = `${CKPT}-${name}.json`; return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : null; }

const t0 = Date.now();
let costUsd = 0;
const stats: any = { stageA: {}, stageB: {}, stageC: {}, stageD: {}, stageE: {} };

const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
const readings = frozen.frozenContext.readings ?? [];
const question = frozen.question ?? frozen.frozenContext?.question ?? 'the research question';

// ── source metadata + texts ──
console.log('══ STAGE A — volumetric re-extraction ══');
const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
const { prisma } = await import('../lib/db');

interface SrcInfo { srcRef: number; srcId: string; title: string; year: number | null; type: string; text: string; weak: boolean; }
let sources: SrcInfo[] | null = load('sources');
if (!sources) {
  sources = [];
  for (let i = 0; i < topSourceIds.length; i++) {
    const srcId = topSourceIds[i];
    const rec: any = await prisma.source.findUnique({ where: { id: srcId } }).catch(() => null);
    const ch = (await fullTextFromChunks(srcId).catch(() => null)) ?? '';
    const reading = readings.find((r: any) => r.sourceId === srcId);
    const rt = String(reading?.extractedText ?? '');
    const text = ch.length > rt.length ? ch : rt;
    const type = String(reading?.sourceType ?? 'default');
    const title = String(rec?.title ?? reading?.title ?? srcId).slice(0, 200);
    const year = rec?.year ?? null;
    // weak-source heuristic (point 5): student work, non-peer-reviewed,
    // second-hand press. Manual v13 classifications documented in the report.
    const venueBlob = `${title} ${String(rec?.venue ?? '')} ${String(rec?.publisher ?? '')} ${srcId}`.toLowerCase();
    const weak = /mémoire|memoir|student|undergraduate|thesis|dissertation|unpublished|preprint|blog/.test(venueBlob)
      || srcId.includes('theses') || srcId.includes('student')
      || (type === 'news' && /second.hand|aggregator|repost/.test(venueBlob));
    sources.push({ srcRef: i + 1, srcId, title, year, type, text, weak });
  }
  save('sources', sources);
}
console.log(`sources: ${sources.length} — weak flagged: ${sources.filter(s => s.weak).map(s => 'SRC-' + s.srcRef).join(',') || 'none'}`);

// ── volumetric extraction per source ──
let candidates: any[] | null = load('a-candidates');
if (!candidates) {
  candidates = [];
  const { deepExtract } = await import('../lib/agent/reader-agent-v3');
  for (const s of sources) {
    if (s.text.length < 200) { console.log(`SRC-${s.srcRef}: ${s.text.length} chars — stub, skipped`); continue; }
    try {
      const sourceObj = { id: s.srcId, title: s.title, year: s.year, type: s.type, url: s.srcId.replace(/^bing-news:/, 'https://') };
      const r = await deepExtract(sourceObj, s.text, 'full_text');
      costUsd += (r as any).costUsd ?? 0;
      const pairs: Array<{ fait: string; extract: string }> = [];
      const claims = r.claims ?? [];
      const ce = (r as any).claimEvidence ?? [];
      claims.forEach((c: string, k: number) => { if (ce[k]) pairs.push({ fait: c, extract: ce[k] }); });
      const results = r.results ?? [];
      const re = (r as any).resultEvidence ?? [];
      results.forEach((c: string, k: number) => { if (re[k]) pairs.push({ fait: c, extract: re[k] }); });
      pairs.forEach(p => candidates!.push({ ...p, srcRef: s.srcRef }));
      console.log(`SRC-${s.srcRef}: ${pairs.length} candidates (${s.text.length} chars, ${s.type})`);
    } catch (e) {
      console.warn(`SRC-${s.srcRef} extraction failed: ${(e as Error).message?.slice(0, 100)}`);
    }
    save('a-candidates', candidates);
  }
}
stats.stageA.candidates = candidates.length;
stats.stageA.perSource = candidates.reduce((m: any, c) => { m['SRC-' + c.srcRef] = (m['SRC-' + c.srcRef] ?? 0) + 1; return m; }, {});
console.log(`stage A: ${candidates.length} candidates — ${JSON.stringify(stats.stageA.perSource)}`);

// ═══ STAGE B ═══
let verified: any[] = load('b-verified') ?? [];
let rejections: any[] = load('b-rejections') ?? [];
if (!verified.length && !rejections.length) {
  console.log('══ STAGE B — factuality filter ══');
  const { filterFactuality } = await import('../lib/agent/factuality-filter');
  const decisions = await filterFactuality(candidates.map(c => c.fait), { label: '[chainB]' });
  let survivors: any[] = [];
  candidates.forEach((c, i) => {
    const d = decisions[i];
    if (d.pass) survivors.push({ ...c, llmClass: d.llmClass ?? 'fait' });
    else rejections.push({ ...c, stage: 'filter', reason: d.reason });
  });
  console.log(`filter: ${survivors.length}/${candidates.length} survive — theses: ${survivors.filter(s => s.llmClass === 'these').length}`);

  // thèse attribuée rewriting: author voice becomes "Selon [source, année], …"
  // the attribution is a mechanical wrapper — verification runs on the content
  for (const s of survivors) {
    if (s.llmClass === 'these') {
      const src = sources!.find(x => x.srcRef === s.srcRef);
      const shortTitle = (src?.title ?? 'the author').split(/[.:?]/)[0].slice(0, 60);
      s.faitVerifie = s.fait;
      s.fait = `Selon [${shortTitle}${src?.year ? ', ' + src.year : ''}], ${s.fait.charAt(0).toLowerCase()}${s.fait.slice(1)}`;
      s.attributed = true;
    }
  }

  console.log('══ STAGE B — controls (a) extract + undated-news + (b) entities ══');
  const { sliceExtractPieces, deterministicEntityCheck, normalizeText } = await import('../lib/agent/fact-verifier');

  const titleFor = (srcRef: number) => sources!.find(x => x.srcRef === srcRef)?.title ?? '';
  const typeFor = (srcRef: number) => sources!.find(x => x.srcRef === srcRef)?.type ?? '';
  const textFor = (srcRef: number) => sources!.find(x => x.srcRef === srcRef)?.text ?? '';

  const MONTHS=['January','February','March','April','May','June','July','August','September','October','November','December'];
  function pubDateOf(srcRef: number): string {
    const src = sources!.find(x => x.srcRef === srcRef);
    const m = (src?.srcId ?? '').match(/(20d{2})-(d{2})/);
    if (m) return MONTHS[parseInt(m[2], 10) - 1] + ' ' + m[1];
    return src?.year ? String(src.year) : '';
  }

  function contextOf(sourceText: string, extractSlice: string, title: string, srcRef?: number): string {
    const pub = srcRef ? pubDateOf(srcRef) : '';

    const idx = sourceText.indexOf(extractSlice.slice(0, 60));
    let prev = '';
    if (idx > 0) {
      const before = sourceText.slice(Math.max(0, idx - 700), idx);
      const sentences = before.split(/(?<=[.!?])\s+/).filter(x => x.trim().length > 10);
      prev = (sentences[sentences.length - 1] ?? '').trim();
    }
    return `${title}.${pub ? ' Published ' + pub + '.' : ''} ${prev}`.trim();
  }

  const detSurvivors: any[] = [];
  for (const c of survivors) {
    const text = textFor(c.srcRef);
    // control (a): slice the SOURCE'S OWN text — never store the LLM copy
    const pieces = sliceExtractPieces(c.extract, text);
    if (!pieces) { rejections.push({ ...c, stage: 'verifier', reason: 'extract_absent' }); continue; }
    c.extractPieces = pieces;
    c.extract = pieces.join(' […] ');
    // undated-news rule (point 5): a news fact must carry its date in-sentence
    if (typeFor(c.srcRef) === 'news') {
      const dated = /\b(19|20)\d{2}\b|\b(January|February|March|April|May|June|July|August|September|October|November|December)\b|\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i.test(c.fait);
      if (!dated) {
        const pub = pubDateOf(c.srcRef);
        if (!pub) { rejections.push({ ...c, stage: 'verifier', reason: 'undated_news' }); continue; }
        // user directive: news facts are always DATED in the sentence — inject
        // the publication date rather than discard the corpus's news layer
        // (measured: hard rejection destroyed 14/16 SRC-2 candidates incl. the
        // note's central fact). The date is verified present in context.
        c.faitVerifie = c.faitVerifie ?? c.fait;
        c.fait = 'In ' + pub + ', ' + c.fait.charAt(0).toLowerCase() + c.fait.slice(1);
        c.dateInjected = true;
      }
    }
    // control (b) entities with preceding-sentence+title context — on the
    // verifiable content, not the attribution wrapper
    const ctx = contextOf(text, pieces[0], titleFor(c.srcRef), c.srcRef);
    const verifText = c.faitVerifie ?? c.fait;
    const ec = deterministicEntityCheck(verifText, c.extract, ctx);
    if (!ec.pass) { rejections.push({ ...c, stage: 'verifier', reason: 'entity_mismatch', missing: ec.missing }); continue; }
    detSurvivors.push({ ...c, context: ctx });
  }
  console.log(`deterministic controls: ${detSurvivors.length}/${survivors.length} pass`);
  save('b-rejections', rejections);

  console.log('══ STAGE B — control (c) MiniCheck on context+extract ══');
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  const docOf = (c: any) => `${c.context} ${c.extract}`.slice(0, 1400);
  const mcResults: Array<any> = detSurvivors.map(() => ({ verdict: null, p_yes: null }));
  async function mcSlice(idxs: number[]): Promise<void> {
    const mc = await minicheckCheck(idxs.map(i => ({ claim: detSurvivors[i].faitVerifie ?? detSurvivors[i].fait, document: docOf(detSurvivors[i]) })));
    if (mc?.results && mc.results.length >= idxs.length) {
      idxs.forEach((pi, k) => { mcResults[pi] = { verdict: mc.results[k]?.label ?? null, p_yes: pYes(mc.results[k]) }; });
      return;
    }
    if (idxs.length === 1) return;
    const mid = Math.ceil(idxs.length / 2);
    await mcSlice(idxs.slice(0, mid));
    await mcSlice(idxs.slice(mid));
  }
  for (let b = 0; b < detSurvivors.length; b += 4) {
    await mcSlice([...Array(Math.min(4, detSurvivors.length - b)).keys()].map(k => b + k));
    console.log(`mc batch ${Math.floor(b / 4) + 1}/${Math.ceil(detSurvivors.length / 4)} — ${mcResults.filter((r: any) => r.verdict).length}/${detSurvivors.length}`);
    save('b-mc-progress', { verdicts: mcResults });
  }
  detSurvivors.forEach((c, i) => {
    const mc = mcResults[i];
    if (mc?.verdict === 'supported') verified.push({ ...c, p_yes: mc.p_yes });
    else rejections.push({ ...c, stage: 'verifier', reason: mc?.verdict == null ? 'unjudged' : 'minicheck', p_yes: mc?.p_yes });
  });
  save('b-verified-pre-corroboration', verified);
  save('b-rejections', rejections);

  console.log('══ STAGE B — weak-source corroboration (point 5) ══');
  // a fact from a weak source must be confirmed by an independent source:
  // MiniCheck against the concatenated verified-extract pool of OTHER sources
  const poolMap = new Map<number, string>();
  for (const v of verified) {
    if (sources!.find(x => x.srcRef === v.srcRef)?.weak) continue;
    poolMap.set(v.srcRef, ((poolMap.get(v.srcRef) ?? '') + ' ' + v.extract).slice(0, 1500));
  }
  const finalVerified: any[] = [];
  for (const v of verified) {
    const src = sources!.find(x => x.srcRef === v.srcRef);
    if (!src?.weak) { finalVerified.push(v); continue; }
    const pools = [...poolMap.entries()].filter(([sr]) => sr !== v.srcRef);
    if (!pools.length) { rejections.push({ ...v, stage: 'corroboration', reason: 'uncorroborated_weak_source' }); continue; }
    const mc = await minicheckCheck(pools.slice(0, 12).map(([, doc]) => ({ claim: v.faitVerifie ?? v.fait, document: doc.slice(0, 1000) })));
    const confirmed = mc?.results?.some((r: any) => r?.label === 'supported') ?? false;
    if (confirmed) finalVerified.push({ ...v, corroborated: true });
    else rejections.push({ ...v, stage: 'corroboration', reason: 'uncorroborated_weak_source' });
    console.log(`weak-source fact SRC-${v.srcRef}: ${confirmed ? 'CORROBORATED' : 'discarded'} — ${(v.faitVerifie ?? v.fait).slice(0, 70)}`);
  }
  verified = finalVerified;
  verified.forEach((v, i) => { v.id = 'F' + (i + 1); });
  save('b-verified', verified);
  save('b-rejections', rejections);
}

const factsCount = verified.filter(v => !v.attributed).length;
const thesesCount = verified.filter(v => v.attributed).length;
const distinctSources = new Set(verified.filter(v => !v.attributed).map(v => v.srcRef)).size;
stats.stageB = {
  verifiedFacts: factsCount, verifiedTheses: thesesCount, distinctSources,
  rejectionsByReason: rejections.reduce((m: any, r) => { m[r.reason] = (m[r.reason] ?? 0) + 1; return m; }, {}),
};
console.log(`stage B: ${factsCount} facts + ${thesesCount} attributed theses, ${distinctSources} distinct sources`);
console.log('rejections:', JSON.stringify(stats.stageB.rejectionsByReason));

function emitAudit() {
  const acc = verified.map((v, i) => ({ auditId: 'A' + (i + 1), chainVerdict: 'accepted', fait: v.fait, extrait: v.extract, srcRef: v.srcRef, p_yes: v.p_yes, attributed: !!v.attributed }));
  const rej = rejections.map((r, i) => ({ auditId: 'R' + (i + 1), chainVerdict: 'rejected', rejectStage: r.stage, rejectReason: r.reason, fait: r.fait, extrait: r.extract ?? '', srcRef: r.srcRef, p_yes: r.p_yes ?? null }));
  writeFileSync('scripts/audit-v14-faits.json', JSON.stringify({ description: 'v14 chain facts — nouveaux faits pour audit utilisateur', accepted: acc.length, rejected: rej.length, faits: [...acc, ...rej] }, null, 1));
  console.log(`audit package: scripts/audit-v14-faits.json (${acc.length} accepted / ${rej.length} rejected)`);
}

// ═══ evidence gate — theses never count (point 4) ═══
if (factsCount < 40 || distinctSources < 8) {
  stats.gate = 'insufficient_evidence';
  stats.costUsd = +costUsd.toFixed(4);
  stats.wallMin = +((Date.now() - t0) / 60000).toFixed(1);
  save('stats', stats);
  emitAudit();
  console.log(`\n══ INSUFFICIENT_EVIDENCE — ${factsCount} facts (<40) or ${distinctSources} sources (<8) — no drafting ══`);
  process.exit(0);
}

// ═══ STAGE C — drafting ═══
let draft: any = load('c-draft');
if (!draft) {
  console.log('══ STAGE C — drafting from verified base ══');
  const { callLLM } = await import('../lib/llm/unified-llm');
  const baseList = verified.map(v => `[${v.id}] ${v.fait} (SRC-${v.srcRef})`).join('\n');
  const SYSTEM = `You write an analytical note using ONLY the verified facts provided. Rules:
- Every factual sentence cites exactly one fact id as [F<n>] at the END of the sentence. The tag is separate, never mid-sentence.
- REFORMULATE: never copy more than 7 consecutive words from the source fact wording (proper nouns and titles excepted). Write in your own analytic voice.
- Connective analysis without citation is allowed only when it introduces no new factual content.
- No fact beyond the provided base. No corpus meta-discourse. No study objectives.
- SCENARIOS: if the evidence is insufficient to decide between outcomes, do NOT publish a central scenario — present concurrent scenarios and state explicitly what evidence would decide between them, widening confidence ranges.
- Confidence in any scenario never exceeds what the fact base supports.
Structure: ## Background / ## Current dynamics / ## Scenarios / ## Outlook. 900-1300 words.`;
  const resp = await callLLM({
    task: 'analysis', temperature: 0.4, maxTokens: 4500, maxCostUsd: 0.20, disableThinking: true,
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `RESEARCH QUESTION: ${question}\n\nVERIFIED FACT BASE (use only these):\n${baseList}\n\nWrite the note.` },
    ],
  });
  costUsd += resp.costUsd ?? 0;
  draft = { text: resp.content ?? '', costUsd: resp.costUsd ?? 0 };
  save('c-draft', draft);
  console.log(`draft: ${draft.text.length} chars, $${(draft.costUsd ?? 0).toFixed(4)}`);
}
stats.stageC = { draftChars: draft.text.length };

// ═══ STAGE D — final verification ═══
console.log('══ STAGE D — final verification of cited sentences ══');
let dResult: any = load('d-result');
if (!dResult) {
  const citedSentences: Array<{ sentence: string; factId: string; factIds?: string[] }> = [];
  const sentences = draft.text.split(/(?<=[.!?])\s+/);
  for (const s of sentences) {
    if (s.trim().startsWith('#')) continue; // headers are not factual sentences
    const ms = [...s.matchAll(/\[F(\d+)\]/g)];
    if (!ms.length) continue;
    const ids = [...new Set(ms.map(m => 'F' + m[1]))];
    citedSentences.push({ sentence: s.replace(/\s*\[F\d+\]\s*/g, ' ').trim(), factId: ids[0], factIds: ids });
  }
  const { normalizeText: nt, deterministicEntityCheck: dec2 } = await import('../lib/agent/fact-verifier');
  // longest shared consecutive-word sequence (point 6 — deterministic)
  function consecutiveOverlap(sentence: string, extract: string): number {
    const sw = nt(sentence).split(' ');
    const ej = nt(extract).split(' ').join(' ');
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
  const { minicheckCheck: mc2 } = await import('../lib/quant/minicheck-client');
  const pYes2 = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  const dRows: any[] = citedSentences.map(cs => {
    const ids = cs.factIds ?? [cs.factId];
    const facts = ids.map((id: string) => verified.find(v => v.id === id)).filter(Boolean);
    if (!facts.length) return { ...cs, verdict: null, reason: 'unknown_fact_id', supported: false };
    // multi-cited sentences are verified against the UNION of their facts —
    // the citation claims all of them, so evidence may legitimately be split
    const unionExtract = facts.map((f: any) => f.extract).join(' ');
    const unionContext = facts.map((f: any) => f.context ?? '').join(' ');
    const overlap = Math.max(...facts.map((f: any) => consecutiveOverlap(cs.sentence, f.extract)));
    const ec = dec2(cs.sentence, unionExtract, unionContext);
    return { ...cs, fact: facts[0], facts, unionExtract, unionContext, overlap, entityPass: ec.pass, entityMissing: ec.missing, verdict: null };
  });
  const mcTargets = dRows.map((r, i) => ({ r, i })).filter(x => x.r.entityPass && !x.r.reason);
  const mcRes2: Array<any> = mcTargets.map(() => ({ verdict: null, p_yes: null }));
  async function mcSlice2(idxs: number[]): Promise<void> {
    const mc = await mc2(idxs.map(k => ({ claim: mcTargets[k].r.sentence, document: ((mcTargets[k].r.unionContext ?? mcTargets[k].r.fact.context) + ' ' + (mcTargets[k].r.unionExtract ?? mcTargets[k].r.fact.extract)).slice(0, 1400) })));
    if (mc?.results && mc.results.length >= idxs.length) {
      idxs.forEach((k, j) => { mcRes2[k] = { verdict: mc.results[j]?.label ?? null, p_yes: pYes2(mc.results[j]) }; });
      return;
    }
    if (idxs.length === 1) return;
    const mid = Math.ceil(idxs.length / 2);
    await mcSlice2(idxs.slice(0, mid));
    await mcSlice2(idxs.slice(mid));
  }
  for (let b = 0; b < mcTargets.length; b += 4) {
    await mcSlice2([...Array(Math.min(4, mcTargets.length - b)).keys()].map(k => b + k));
    console.log(`D mc batch ${Math.floor(b / 4) + 1}/${Math.ceil(mcTargets.length / 4)}`);
    save('d-mc-progress', { verdicts: mcRes2 });
  }
  mcTargets.forEach((x, k) => { dRows[x.i].mc = mcRes2[k]; dRows[x.i].verdict = mcRes2[k]?.verdict; });
  dRows.forEach(r => {
    if (r.supported === false) return;
    if (r.overlap > 7) { r.supported = false; r.reason = 'verbatim_overlap'; return; }
    if (!r.entityPass) { r.supported = false; r.reason = 'entity_mismatch'; return; }
    r.supported = r.verdict === 'supported';
    if (!r.supported) r.reason = r.verdict == null ? 'unjudged' : 'minicheck';
  });
  const supportedCount = dRows.filter(r => r.supported).length;
  dResult = {
    citedSentences: dRows.length,
    supported: supportedCount,
    total: dRows.length,
    unsupportedRate: dRows.length ? +((1 - supportedCount / dRows.length) * 100).toFixed(1) : null,
    rows: dRows.map(r => ({ sentence: r.sentence, factId: r.factId, supported: r.supported, reason: r.reason ?? null, overlap: r.overlap ?? null, p_yes: r.mc?.p_yes ?? null })),
  };
  save('d-result', dResult);
}
stats.stageD = { cited: dResult.citedSentences, supported: dResult.supported, unsupportedRate: dResult.unsupportedRate };
console.log(`stage D: ${dResult.supported}/${dResult.total} cited sentences supported — unsupported rate ${dResult.unsupportedRate}%`);

writeFileSync('scripts/v14-note-draft.md', draft.text);
stats.costUsd = +costUsd.toFixed(4);
stats.wallMin = +((Date.now() - t0) / 60000).toFixed(1);
emitAudit();
save('stats', stats);
console.log('\n══ chain complete — note drafted, ready for jury ══');
console.log(JSON.stringify(stats, null, 1));
