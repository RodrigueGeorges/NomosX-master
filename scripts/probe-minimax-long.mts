const { callLLM } = await import('../lib/llm/unified-llm');
const t0 = Date.now();
try {
  const r = await callLLM({
    task: 'fact_check', temperature: 0, maxTokens: 500, maxCostUsd: 0.02, timeoutMs: 300000,
    provider: 'freepool', forceEndpoint: 'nvidia', forceModel: 'minimaxai/minimax-m3.1-flash', disableThinking: true,
    messages: [
      { role: 'system', content: 'Answer YES or NO first token.' },
      { role: 'user', content: 'Is water wet? YES or NO?' },
    ],
  });
  console.log('minimax long-probe: OK ' + (Date.now() - t0) + 'ms — ' + JSON.stringify((r.content ?? '').slice(0, 60)));
} catch (e) {
  console.log('minimax long-probe: ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 130));
}
process.exit(0);
