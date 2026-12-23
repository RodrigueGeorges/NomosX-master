import { readFileSync } from 'fs';
const verified = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
const { callLLM } = await import('../lib/llm/unified-llm');
const baseList = verified.map((v: any) => `[${v.id}] ${v.fait} (SRC-${v.srcRef})`).join('\n');
console.log('base list chars:', baseList.length, 'facts:', verified.length);
const resp = await callLLM({
  task: 'analysis', temperature: 0.4, maxTokens: 4500, maxCostUsd: 0.20, disableThinking: true,
  messages: [
    { role: 'system', content: 'You write an analytical note using ONLY the verified facts provided. Every factual sentence cites exactly one fact id as [F<n>] at the END of the sentence. REFORMULATE: never copy more than 7 consecutive words. Structure: ## Background / ## Current dynamics / ## Scenarios / ## Outlook. 900-1300 words.' },
    { role: 'user', content: `RESEARCH QUESTION: Saudi-Israel normalization prospects\n\nVERIFIED FACT BASE (use only these):\n${baseList}\n\nWrite the note.` },
  ],
});
console.log('provider:', resp.provider, 'model:', resp.model);
console.log('content length:', (resp.content ?? '').length);
console.log('first 300:', (resp.content ?? '').slice(0, 300));
console.log('cost:', resp.costUsd);
