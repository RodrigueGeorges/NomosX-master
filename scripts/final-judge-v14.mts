import { readFileSync, writeFileSync } from 'fs';
const draft = { text: readFileSync('scripts/v14-note-draft.md', 'utf8') };
const { callLLM } = await import('../lib/llm/unified-llm');
const plainText = draft.text.replace(/<[^>]+>/g, ' ').slice(0, 24000);
const question = 'Saudi-Israel normalization prospects';
const t1 = Date.now();
const verdict = await callLLM({
  task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 400, maxCostUsd: 0.05,
  messages: [
    { role: 'system', content: 'You are the senior editor of a forecasting think tank making the final publication decision on ONE candidate note. Judge strictly:\n- Coherence: does the analysis support the stated thesis end-to-end?\n- Position match: does the published probability/verdict match the reasoning?\n- Unsupported claims: any numeric claim or probability asserted without evidence?\nReturn JSON: {"publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<the single worst defect or empty>"}' },
    { role: 'user', content: 'QUESTION: ' + question + '\n\nNOTE (final artifact):\n' + plainText },
  ],
});
let parsed: any = null;
try { parsed = JSON.parse(verdict.content || '{}'); } catch { }
const out = {
  wallSeconds: +((Date.now() - t1) / 1000).toFixed(1),
  provider: verdict.provider ?? null, model: verdict.model ?? null,
  jsonValid: parsed !== null, publishable: parsed?.publishable ?? null,
  reason: String(parsed?.reason ?? '').slice(0, 300),
  fatalIssue: String(parsed?.fatalIssue ?? '').slice(0, 300),
  costUsd: verdict.costUsd ?? 0,
};
writeFileSync('scripts/v14-final-judge.json', JSON.stringify(out, null, 1));
console.log('final judge:', JSON.stringify(out, null, 1));
