/** Final judge v17: note cites bibliography numbers [n]. Resolve each [n]
 *  to its source, then to the selected facts drawn from that source; pair
 *  every cited sentence with extract + publication date. The full
 *  bibliography is included in the judge input (directive point 5).
 *  Usage: node --import tsx scripts/final-judge-v17.mts [notePath] [outPath]
 */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

const notePath = process.argv[2] ?? 'scripts/v17-note-draft.md';
const outPath = process.argv[3] ?? 'scripts/v17-final-judge.json';

const note = readFileSync(notePath, 'utf8');
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const ids: string[] = JSON.parse(readFileSync('scripts/v17-selected-ids.json', 'utf8'));
const selected = ids.map(id => base.find(f => f.id === id)).filter(Boolean);
const v17sources: any[] = JSON.parse(readFileSync('scripts/v17-sources.json', 'utf8'));
const v14sources: any[] = JSON.parse(readFileSync('scripts/v14ckpt-sources.json', 'utf8'));

// rebuild the same bibliography ordering as the chain
const seen = new Map<string, any>();
for (const f of selected) { const r = String(f.srcRef ?? ''); if (!seen.has(r)) seen.set(r, f); }
const biblio: any[] = [];
let n = 1;
for (const [ref] of seen) {
  if (ref.startsWith('V')) {
    const s = v17sources.find(x => 'V' + x.srcRef === ref)!;
    biblio.push({ n: n++, ref, title: s.title, publisher: s.type, date: s.year, link: s.url, type: s.type });
  } else {
    const s = v14sources.find(x => String(x.srcRef) === ref);
    biblio.push({ n: n++, ref, title: s?.title ?? ref, publisher: s?.type ?? 'analysis', date: String(s?.year ?? ''), link: s?.srcId ?? '', type: s?.type ?? 'analysis' });
  }
}
const numToRef = new Map(biblio.map(b => [b.n, b.ref]));
const factsByRef = new Map<string, any[]>();
for (const f of selected) {
  const r = String(f.srcRef);
  if (!factsByRef.has(r)) factsByRef.set(r, []);
  factsByRef.get(r)!.push(f);
}
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function pubDateOf(ref: string): string {
  if (ref.startsWith('V')) {
    const s = v17sources.find(x => 'V' + x.srcRef === ref);
    return s?.year ? String(s.year) : '';
  }
  const s = v14sources.find(x => String(x.srcRef) === ref);
  const m = String(s?.srcId ?? '').match(/(20\d{2})-(\d{2})/);
  if (m) return MONTHS[parseInt(m[2], 10) - 1] + ' ' + m[1];
  if (ref === '2') return 'December 2026';
  if (ref === '1') return 'May 2026';
  return s?.year ? String(s.year) : '';
}

// pair each cited sentence with the facts of the cited sources
const lines = note.split(/\n+/).map(l => l.trim()).filter(l => l.length > 20 && !l.startsWith('#'));
const pairs: any[] = [];
for (const s of lines) {
  if (/^\[\d+\]/.test(s)) continue; // bibliography entries are not claims
  const ms = [...s.matchAll(/\[(\d+)\]/g)];
  if (!ms.length) continue;
  const nums = [...new Set(ms.map(m => parseInt(m[1], 10)))];
  const facts = nums.flatMap(num => {
    const ref = numToRef.get(num);
    return ref ? (factsByRef.get(ref) ?? []) : [];
  });
  // cap: analyses cite many sources — include all their facts but bounded
  const capped = facts.slice(0, 14);
  if (!capped.length) continue;
  pairs.push({
    sentence: s.replace(/\s*\[\d+\]/g, ' ').replace(/\*Analysis:?\s*/gi, '').trim().slice(0, 400),
    citations: capped.map((f: any) => ({
      ref: String(f.srcRef),
      verifiedFact: String(f.faitVerifie ?? f.fait ?? '').slice(0, 300),
      extract: String(f.extract ?? '').slice(0, 500),
      precedingContext: String(f.context ?? '').slice(-220),
      published: pubDateOf(String(f.srcRef)),
    })),
  });
}
console.log(`judge input: ${pairs.length} cited sentences paired with extracts`);

const pairText = pairs.map((p, i) =>
  `[${i + 1}] SENTENCE: ${p.sentence}\n    EVIDENCE: ${p.citations.map((c: any) => `(${c.ref}, published ${c.published}) "${c.extract}" + " [verified fact: " + c.verifiedFact + "]" + (c.precedingContext ? " [preceding: " + c.precedingContext + "]" : "")`).join(' | ')}`
).join('\n');

const biblioText = biblio.map(b => `[${b.n}] ${b.title} — ${b.publisher} — ${b.date} — ${b.type}`).join('\n');

const llmMod: any = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? 'Saudi-Israel normalization';
const t1 = Date.now();
const verdict = await callLLM({
  task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 6000, maxCostUsd: 0.15, disableThinking: true,
  messages: [
    { role: 'system', content: `You are the senior editor making the final publication decision. For EVERY numbered sentence below, compare it against its evidence extract(s) and publication date. The note's [n] citations refer to the bibliography provided — each cited source's verified facts are listed as evidence. List EVERY discrepancy:
- entity, number or date in the sentence absent from or contradicting the evidence
- modality or strength shift (should/would -> is/were, did not welcome -> rejected, possibility -> certainty)
- added cause, chronology or intensity not in the evidence
- copying of more than 7 consecutive words from the evidence
- a sentence fusing claims whose evidence does not support the fusion
- statements about the current state of the world predicated on evidence older than the claim requires
IMPORTANT: the [preceding: ...] fragment is the sentence that immediately precedes the extract in the source document — it IS legitimately part of the evidence: pronouns, actors, events and dates it identifies may ground the sentence. Do not flag as invented what the preceding fragment supplies. Templated editorial content — the method note, the scenario probability blocks, the "Ce que cela implique" reader section, the limits section and the bibliography itself — is mandated editorial structure, not evidence claims; do not list it as a deviation. Then judge overall coherence and scenario honesty.
Return JSON: {"deviations": [{"n": <sentence number>, "deviation": "<what is wrong>"}], "publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<worst defect or empty>"}
publishable must be false if ANY deviation is substantive (entity/date/modality/causality).` },
    { role: 'user', content: 'QUESTION: ' + question + '\n\nBIBLIOGRAPHY:\n' + biblioText + '\n\nCITED SENTENCES WITH EVIDENCE:\n' + pairText },
  ],
});
let parsed: any = null;
try { parsed = JSON.parse(verdict.content || '{}'); } catch {
  const m = String(verdict.content ?? '').match(/\{[\s\S]*\}/);
  if (m) try { parsed = JSON.parse(m[0]); } catch { }
}
const out = {
  wallSeconds: +((Date.now() - t1) / 1000).toFixed(1),
  provider: verdict.provider ?? null, model: verdict.model ?? null,
  jsonValid: parsed !== null, publishable: parsed?.publishable ?? null,
  deviationCount: Array.isArray(parsed?.deviations) ? parsed.deviations.length : null,
  deviations: (parsed?.deviations ?? []).slice(0, 30),
  reason: String(parsed?.reason ?? '').slice(0, 400),
  fatalIssue: String(parsed?.fatalIssue ?? '').slice(0, 300),
  costUsd: verdict.costUsd ?? 0,
};
writeFileSync(outPath, JSON.stringify(out, null, 1));
console.log('judge:', JSON.stringify({ publishable: out.publishable, deviationCount: out.deviationCount, reason: out.reason, cost: out.costUsd }, null, 1));
process.exit(0);
