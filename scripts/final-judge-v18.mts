/** Final judge v18: pairs each cited sentence with ITS mapped facts
 *  (scripts/v18-sentence-map.json) — exact extract + context per fact.
 *  Bibliography = the note's own Sources section [1]-[9].
 *  Usage: node --import tsx scripts/final-judge-v18.mts [notePath] [outPath]
 */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

const notePath = process.argv[2] ?? 'scripts/v18-note.md';
const outPath = process.argv[3] ?? 'scripts/v18-final-judge.json';

const note = readFileSync(notePath, 'utf8');
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const smap: any[] = JSON.parse(readFileSync('scripts/v18-sentence-map.json', 'utf8'));

// bibliography verbatim from the note's Sources section
const bibSection = note.split('## Sources')[1] ?? '';
const biblioText = bibSection.split('\n').map(l => l.trim()).filter(l => /^\d+\.\s/.test(l)).join('\n');

// build pairs: find each mapped sentence's occurrence in the note (normalized)
const norm = (s: string) => s.replace(/\s+/g, ' ').replace(/\[\d+\]/g, ' ').replace(/\*+/g, '').replace(/\s+([.,;:!?])/g, '$1').trim().toLowerCase();
const noteNorm = norm(note);
const pairs: any[] = [];
for (const m of smap) {
  const probe = norm(m.sentence).slice(0, 60);
  if (!noteNorm.includes(probe)) { console.log('MISS', m.id, m.sentence.slice(0, 60)); continue; }
  const facts = m.facts.map((id: string) => base.find(x => x.id === id)).filter(Boolean);
  pairs.push({
    id: m.id, src: m.src,
    sentence: m.sentence,
    citations: facts.map((f: any) => ({
      ref: String(f.srcRef),
      fact: String(f.fait ?? '').slice(0, 300),
      extract: String(f.extract ?? '').slice(0, 600),
      context: String(f.context ?? '').slice(0, 250),
    })),
  });
}
console.log(`judge input: ${pairs.length} cited sentences paired with mapped extracts`);

const pairText = pairs.map((p, i) =>
  `[${i + 1}] SENTENCE (note [${p.src}]): ${p.sentence}\n    EVIDENCE: ${p.citations.map((c: any) => `(${c.ref}) "${c.extract}" [fact: ${c.fact}] [context: ${c.context}]`).join(' | ')}`
).join('\n');

const llmMod: any = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? 'Saudi-Israel normalization';
const t1 = Date.now();
const verdict = await callLLM({
  task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 6000, maxCostUsd: 0.15, disableThinking: true,
  messages: [
    { role: 'system', content: `You are the senior editor making the final publication decision. For EVERY numbered sentence below, compare it against its evidence extract(s) and context. The note's [n] citations refer to the bibliography provided — each cited source's mapped verified facts are listed as evidence. List EVERY discrepancy:
- entity, number or date in the sentence absent from or contradicting the evidence
- modality or strength shift (should/would -> is/were, did not welcome -> rejected, possibility -> certainty)
- added cause, chronology or intensity not in the evidence
- copying of more than 7 consecutive words from the evidence
- a sentence fusing claims whose evidence does not support the fusion
- statements about the current state of the world predicated on evidence older than the claim requires
IMPORTANT: the [context: ...] fragment is bibliographic metadata about the source (author, date, section) — it legitimately grounds publication dates and attributions. Templated editorial content — the method note, the scenario table, the "What this implies" section, the limits section and the bibliography itself — is mandated editorial structure, not evidence claims; do not list it as a deviation. Then judge overall coherence and scenario honesty.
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
