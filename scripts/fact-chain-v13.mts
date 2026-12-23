/**
 * Structured fact chain — v13 partial replay (user arbitration 2026-12-23, point 4):
 *   A. extracts → candidate facts in JSON {fait, extractIdx} — NEVER re-decomposed from prose
 *   B. factuality filter → three-control verifier → verified fact base {id, fait, srcRef, extrait}
 *      gate: <40 verified facts or <8 distinct sources → insufficient_evidence, no drafting
 *   C. analyst writes ONLY from the verified base, citations reference fact ids
 *   D. final re-verification of each cited sentence against its extract
 * Stages checkpoint to disk — a crash never loses earlier spend.
 */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

const CKPT = 'scripts/fact-chain';
const load = (f: string) => existsSync(`${CKPT}-${f}.json`) ? JSON.parse(readFileSync(`${CKPT}-${f}.json`, 'utf8')) : null;
const save = (f: string, d: any) => writeFileSync(`${CKPT}-${f}.json`, JSON.stringify(d, null, 1));

const t0 = Date.now();
const stats: any = { stageA: {}, stageB: {}, stageC: {}, stageD: {} };
let costUsd = 0;

// ═══ STAGE A — candidate fact production ═══
let candidates: any[] = load('a-candidates') ?? [];
if (!candidates.length) {
  console.log('══ STAGE A — fact production from extracts ══');
  const enriched = JSON.parse(readFileSync('scripts/v13-enriched-readings.json', 'utf8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const groups = Object.values(enriched.readings).flatMap((g: any) => Array.isArray(g) ? g : [g]);
  const { callLLM } = await import('../lib/llm/unified-llm');

  const SYSTEM = `You write atomic verifiable facts from numbered source extracts. Rules:
- Each fact is ONE complete sentence, understandable standalone (no "this", "the incident", unresolved references).
- Each fact must be fully supported by exactly ONE extract — copy nothing the extract does not say.
- Preserve every number, date and actor name EXACTLY as written in the extract.
- Never write about the corpus, the sources, "the literature", or what is "documented/reported" — write the fact itself.
- Never write the aim of a study ("this article examines…") — only findings/events.
Return strict JSON: {"facts": [{"fait": "…", "extractIdx": <number>}, …]} — at most 12 facts, only the most load-bearing.`;

  for (const r of groups) {
    if (!r.citable) continue;
    const srcRef = topSourceIds.indexOf(r.sourceId) + 1;
    if (srcRef < 1) continue;
    const extracts: string[] = [...(r.claimEvidence ?? []), ...(r.resultEvidence ?? [])]
      .filter((e: any) => typeof e === 'string' && e.trim().length > 40)
      .slice(0, 14);
    if (!extracts.length) continue;
    const listing = extracts.map((e, i) => `[E${i + 1}] ${e}`).join('\n\n');
    try {
      const resp = await callLLM({
        task: 'analysis', jsonMode: true, temperature: 0.2, maxTokens: 3000, maxCostUsd: 0.05,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: `Write atomic facts from these verbatim extracts (SRC-${srcRef}):\n\n${listing}` },
        ],
      });
      costUsd += resp.costUsd ?? 0;
      const parsed = JSON.parse(resp.content ?? '{}');
      const facts = Array.isArray(parsed.facts) ? parsed.facts : [];
      let kept = 0;
      for (const f of facts) {
        const idx = Number(f.extractIdx);
        const fait = String(f.fait ?? '').trim();
        if (!fait || idx < 1 || idx > extracts.length) continue;
        if (fait.length < 30 || fait.length > 400) continue;
        candidates.push({ fait, srcRef, extractIdx: idx, extract: extracts[idx - 1] });
        kept++;
      }
      console.log(`SRC-${srcRef}: ${kept}/${facts.length} facts kept (${extracts.length} extracts)`);
    } catch (e) {
      console.log(`SRC-${srcRef}: production failed — ${String((e as Error)?.message ?? e).slice(0, 100)}`);
    }
    save('a-candidates', candidates);
  }
  // cap at 150 candidates (directive) — keep source diversity: round-robin
  if (candidates.length > 150) {
    const bySrc = new Map<number, any[]>();
    for (const c of candidates) {
      if (!bySrc.has(c.srcRef)) bySrc.set(c.srcRef, []);
      bySrc.get(c.srcRef)!.push(c);
    }
    const capped: any[] = [];
    let round = 0;
    while (capped.length < 150) {
      let added = false;
      for (const arr of bySrc.values()) {
        if (arr[round]) { capped.push(arr[round]); added = true; }
        if (capped.length >= 150) break;
      }
      if (!added) break;
      round++;
    }
    candidates = capped;
    save('a-candidates', candidates);
  }
}
stats.stageA = { candidates: candidates.length, sources: new Set(candidates.map(c => c.srcRef)).size };
console.log(`stage A: ${candidates.length} candidates from ${stats.stageA.sources} sources`);

// ═══ STAGE B — filter + verify ═══
let verified: any[] = load('b-verified') ?? [];
let rejections: any[] = load('b-rejections') ?? [];
if (!verified.length && !rejections.length) {
  console.log('══ STAGE B — factuality filter ══');
  const { filterFactuality } = await import('../lib/agent/factuality-filter');
  const decisions = await filterFactuality(candidates.map(c => c.fait), { label: '[chainB]' });
  const survivors: any[] = [];
  candidates.forEach((c, i) => {
    const d = decisions[i];
    if (d.pass) survivors.push(c);
    else rejections.push({ ...c, stage: 'filter', reason: d.reason });
  });
  console.log(`filter: ${survivors.length}/${candidates.length} survive — rejected by reason: ${JSON.stringify(rejections.reduce((m: any, r) => { m[r.reason] = (m[r.reason] ?? 0) + 1; return m; }, {}))}`);
  save('b-rejections', rejections);

  console.log('══ STAGE B — three-control verification ══');
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
  const { extractPresentInSource, deterministicEntityCheck } = await import('../lib/agent/fact-verifier');
  const textCache = new Map<number, string>();
  async function textFor(srcRef: number): Promise<string> {
    if (textCache.has(srcRef)) return textCache.get(srcRef)!;
    const srcId = topSourceIds[srcRef - 1];
    const chunked = await fullTextFromChunks(srcId).catch(() => null);
    const reading = (frozen.frozenContext.readings ?? []).find((r: any) => r.sourceId === srcId);
    const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
    textCache.set(srcRef, text);
    return text;
  }
  function contextOf(sourceText: string, extract: string): string {
    const probe = extract.slice(0, 60).replace(/[’‘]/g, "'");
    const normSrc = sourceText.replace(/[’‘]/g, "'");
    const idx = normSrc.indexOf(probe);
    if (idx <= 0) return '';
    const before = normSrc.slice(Math.max(0, idx - 600), idx);
    const sentences = before.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 10);
    const prev = sentences[sentences.length - 1] ?? '';
    return prev.trim();
  }

  // control (a)+(b) deterministic
  const detSurvivors: any[] = [];
  for (const c of survivors) {
    const text = await textFor(c.srcRef);
    const present = extractPresentInSource(c.extract, text);
    if (!present) { rejections.push({ ...c, stage: 'verifier', reason: 'extract_absent' }); continue; }
    const ctx = contextOf(text, c.extract);
    const ec = deterministicEntityCheck(c.fait, c.extract, ctx);
    if (!ec.pass) { rejections.push({ ...c, stage: 'verifier', reason: 'entity_mismatch', missing: ec.missing }); continue; }
    detSurvivors.push({ ...c, context: ctx });
  }
  console.log(`deterministic controls: ${detSurvivors.length}/${survivors.length} pass`);

  // control (c) MiniCheck batched
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  const mcResults: Array<any> = detSurvivors.map(() => ({ verdict: null, p_yes: null }));
  async function mcSlice(idxs: number[]): Promise<void> {
    const mc = await minicheckCheck(idxs.map(i => ({ claim: detSurvivors[i].fait, document: detSurvivors[i].extract.slice(0, 1000) })));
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
    console.log(`mc batch ${Math.floor(b / 4) + 1}/${Math.ceil(detSurvivors.length / 4)} — ${mcResults.filter(r => r.verdict).length}/${detSurvivors.length}`);
    // incremental checkpoint of mc verdicts
    save('b-mc-progress', mcResults.map((m, i) => ({ i, ...m })));
  }
  detSurvivors.forEach((c, i) => {
    const mc = mcResults[i];
    if (mc?.verdict === 'supported') verified.push({ ...c, p_yes: mc.p_yes });
    else rejections.push({ ...c, stage: 'verifier', reason: mc?.verdict == null ? 'unjudged' : 'minicheck', p_yes: mc?.p_yes });
  });
  // assign stable ids
  verified.forEach((v, i) => { v.id = 'F' + (i + 1); });
  save('b-verified', verified);
  save('b-rejections', rejections);
}
const distinctSources = new Set(verified.map(v => v.srcRef)).size;
stats.stageB = {
  verified: verified.length, distinctSources,
  rejectionsByReason: rejections.reduce((m: any, r) => { m[r.reason] = (m[r.reason] ?? 0) + 1; return m; }, {}),
};
console.log(`stage B: ${verified.length} verified facts, ${distinctSources} distinct sources`);
console.log('rejections:', JSON.stringify(stats.stageB.rejectionsByReason));

// ═══ evidence gate ═══
if (verified.length < 40 || distinctSources < 8) {
  stats.gate = 'insufficient_evidence';
  save('stats', { ...stats, costUsd, wallMin: (Date.now() - t0) / 60000 });
  console.log(`\n══ INSUFFICIENT_EVIDENCE — ${verified.length} facts (<40) or ${distinctSources} sources (<8) — no drafting ══`);
  process.exit(0);
}

// ═══ STAGE C — analyst writes from the verified base only ═══
let draft: any = load('c-draft');
if (!draft) {
  console.log('══ STAGE C — drafting from verified base ══');
  const { callLLM } = await import('../lib/llm/unified-llm');
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const question = frozen.question ?? frozen.frozenContext?.question ?? 'the research question';
  const baseList = verified.map(v => `[${v.id}] ${v.fait} (source: SRC-${v.srcRef})`).join('\n');
  const SYSTEM = `You write an analytical note using ONLY the verified facts provided. Rules:
- Every factual sentence must cite exactly one fact id as [F<n>], placed at the end of the sentence.
- The citation tag is separate from the sentence text — never mid-sentence.
- You may write connective analysis WITHOUT citation only when it introduces no new factual content.
- No fact beyond the provided base. No corpus meta-discourse ("the sources show…"). No study objectives.
- Where evidence is thin or contested, say so explicitly and widen the confidence range instead of asserting.
Structure: ## Background / ## Current dynamics / ## Scenarios (with explicit confidence caveats) / ## Outlook. 900-1300 words.`;
  const resp = await callLLM({
    task: 'analysis', temperature: 0.4, maxTokens: 4000, maxCostUsd: 0.15,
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

// ═══ STAGE D — final re-verification of cited sentences ═══
console.log('══ STAGE D — final verification of cited sentences ══');
const citedSentences: Array<{ sentence: string; factId: string }> = [];
const sentences = draft.text.split(/(?<=[.!?])\s+/);
for (const s of sentences) {
  const m = s.match(/\[F(\d+)\]/);
  if (m) citedSentences.push({ sentence: s.replace(/\s*\[F\d+\]\s*/g, ' ').trim(), factId: 'F' + m[1] });
}
stats.stageD.citedSentences = citedSentences.length;
stats.stageD.uncitedFactual = sentences.filter((s: string) => s.trim().length > 60 && !/\[F\d+\]/.test(s) && /^(?!#)/.test(s.trim()) && !/^(##|in sum|overall|the outlook)/i.test(s.trim())).length;
const { deterministicEntityCheck: dec2 } = await import('../lib/agent/fact-verifier');
const { minicheckCheck: mc2 } = await import('../lib/quant/minicheck-client');
const pYes2 = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
const dRows: any[] = citedSentences.map(cs => {
  const fact = verified.find(v => v.id === cs.factId);
  if (!fact) return { ...cs, verdict: null, reason: 'unknown_fact_id' };
  const ec = dec2(cs.sentence, fact.extract, fact.context ?? '');
  return { ...cs, fact, entityPass: ec.pass, entityMissing: ec.missing, verdict: null };
});
// batch minicheck on entity-passing rows
const mcTargets = dRows.map((r, i) => ({ r, i })).filter(x => x.r.entityPass);
const mcRes2: Array<any> = mcTargets.map(() => ({ verdict: null, p_yes: null }));
async function mcSlice2(idxs: number[]): Promise<void> {
  const mc = await mc2(idxs.map(k => ({ claim: mcTargets[k].r.sentence, document: mcTargets[k].r.fact.extract.slice(0, 1000) })));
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
}
mcTargets.forEach((x, k) => { dRows[x.i].mc = mcRes2[k]; dRows[x.i].verdict = mcRes2[k]?.verdict; });
dRows.forEach(r => {
  if (r.reason === 'unknown_fact_id') { r.supported = false; return; }
  if (!r.entityPass) { r.supported = false; r.reason = 'entity_mismatch'; return; }
  r.supported = r.verdict === 'supported';
  if (!r.supported) r.reason = r.verdict == null ? 'unjudged' : 'minicheck';
});
const supportedCount = dRows.filter(r => r.supported).length;
stats.stageD.supported = supportedCount;
stats.stageD.total = dRows.length;
stats.stageD.rate = dRows.length ? +(supportedCount / dRows.length * 100).toFixed(1) : null;
stats.stageD.unsupportedRate = dRows.length ? +((1 - supportedCount / dRows.length) * 100).toFixed(1) : null;
save('d-verdicts', dRows.map(r => ({ sentence: r.sentence.slice(0, 150), factId: r.factId, supported: r.supported, reason: r.reason ?? null, p_yes: r.mc?.p_yes ?? null })));

stats.costUsd = +costUsd.toFixed(4);
stats.wallMin = +((Date.now() - t0) / 60000).toFixed(1);
save('stats', stats);
console.log('\n══ CHAIN COMPLETE ══');
console.log(JSON.stringify(stats, null, 1));
process.exit(0);
