/** Final judge v15 (point 6): the judge receives every cited sentence WITH
 *  its supporting extract and publication date, and must list discrepancies.
 *  Acceptance test: it must REFUSE the v14 note.
 *  Usage: node --import tsx scripts/final-judge-v15.mts [notePath] [basePath] [outPath]
 */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

const notePath = process.argv[2] ?? 'scripts/v14-note-draft.md';
const basePath = process.argv[3] ?? 'scripts/v14ckpt-b-verified.json';
const outPath = process.argv[4] ?? 'scripts/v15-final-judge-on-v14.json';

const note = readFileSync(notePath, 'utf8');
const base: any[] = JSON.parse(readFileSync(basePath, 'utf8'));
const sources: any[] = JSON.parse(readFileSync('scripts/v14ckpt-sources.json', 'utf8'));
const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
function pubDateOf(srcRef: number): string {
  const src = sources.find(x => x.srcRef === srcRef);
  const m = String(src?.srcId ?? '').match(/(20\d{2})-(\d{2})/);
  if (m) return MONTHS[parseInt(m[2], 10) - 1] + ' ' + m[1];
  if (srcRef === 2) return 'December 2026';
  if (srcRef === 1) return 'May 2026';
  return src?.year ? String(src.year) : '';
}

// pair each cited sentence with its fact's extract + date — the v15 note is
// one sentence per paragraph; splitting on sentence punctuation would sever
// the trailing [F<n>] tag from its sentence (measured: 0 pairs)
const lines = note.split(/\n+/).map(l => l.trim()).filter(l => l.length > 20 && !l.startsWith('#'));
const pairs: any[] = [];
for (const s of lines) {
  const ms = [...s.matchAll(/\[F(\d+)\]/g)];
  if (!ms.length) continue;
  const ids = [...new Set(ms.map(m => 'F' + m[1]))];
  const facts = ids.map(id => base.find(v => v.id === id)).filter(Boolean);
  if (!facts.length) continue;
  pairs.push({
    sentence: s.replace(/\s*\[F\d+\]\s*/g, ' ').trim().slice(0, 400),
    citations: facts.map((f: any) => ({
      id: f.id,
      verifiedFact: String(f.fait ?? '').slice(0, 300),
      extract: String(f.extract ?? '').slice(0, 500),
      // the verification context is part of the evidence: pronoun and actor
      // resolution legitimately lives in the preceding sentence (measured:
      // without it the judge flags context-resolved attributions as invented)
      precedingContext: String(f.context ?? '').slice(-220),
      published: pubDateOf(f.srcRef),
    })),
  });
}
console.log(`judge input: ${pairs.length} cited sentences paired with extracts`);

const pairText = pairs.map((p, i) =>
  `[${i + 1}] SENTENCE: ${p.sentence}\n    EVIDENCE: ${p.citations.map((c: any) => `(${c.id}, published ${c.published}) "${c.extract}" + " [verified fact: " + c.verifiedFact + "]" + (c.precedingContext ? " [preceding: " + c.precedingContext + "]" : "")`).join(' | ')}`
).join('\n');

const llmMod: any = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const question = 'Saudi-Israel normalization prospects';
const t1 = Date.now();
const verdict = await callLLM({
  task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 6000, maxCostUsd: 0.15, disableThinking: true,
  messages: [
    { role: 'system', content: `You are the senior editor making the final publication decision. For EVERY numbered sentence below, compare it against its evidence extract(s) and publication date. List EVERY discrepancy:
- entity, number or date in the sentence absent from or contradicting the evidence
- modality or strength shift (should/would -> is/were, did not welcome -> rejected, possibility -> certainty)
- added cause, chronology or intensity not in the evidence
- copying of more than 7 consecutive words from the evidence
- a sentence fusing claims whose evidence does not support the fusion
- statements about the current state of the world predicated on evidence older than the claim requires
IMPORTANT: the [preceding: ...] fragment is the sentence that immediately precedes the extract in the source document — it IS legitimately part of the evidence: pronouns, actors, events and dates it identifies may ground the sentence. Do not flag as invented what the preceding fragment supplies. Then judge overall coherence and scenario honesty.
Return JSON: {"deviations": [{"n": <sentence number>, "deviation": "<what is wrong>"}], "publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<worst defect or empty>"}
publishable must be false if ANY deviation is substantive (entity/date/modality/causality).` },
    { role: 'user', content: 'QUESTION: ' + question + '\n\nCITED SENTENCES WITH EVIDENCE:\n' + pairText },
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
