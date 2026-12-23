const { callLLM } = await import('../lib/llm/unified-llm');
const t0 = Date.now();
try {
  const r = await callLLM({
    task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 200000,
    provider: 'freepool', forceEndpoint: 'nvidia', forceModel: 'google/gemma-3-12b-it', disableThinking: true,
    messages: [
      { role: 'system', content: 'You are a strict binary judge. Answer YES or NO as the very first token, then one sentence.' },
      { role: 'user', content: 'CRITERION: the note cites its sources. NOTE: "The UAE normalized in 2020 [SRC-3]." YES or NO?' },
    ],
  });
  console.log('gemma: OK ' + (Date.now() - t0) + 'ms — ' + JSON.stringify((r.content ?? '').slice(0, 100)));
} catch (e) {
  console.log('gemma: ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 130));
}
process.exit(0);
