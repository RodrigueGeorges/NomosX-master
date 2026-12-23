const { preflightJuryAvailability } = await import('../lib/agent/binary-criteria-judge');
// direct probe of just the nemotron fallback path
const { callLLM } = await import('../lib/llm/unified-llm');
const t0 = Date.now();
try {
  const r = await callLLM({
    task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 240000,
    provider: 'freepool', forceEndpoint: 'nvidia', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b', disableThinking: true,
    messages: [
      { role: 'system', content: 'Answer with the single word YES.' },
      { role: 'user', content: 'ping' },
    ],
  });
  console.log('direct nvidia nemotron probe: OK ' + (Date.now() - t0) + 'ms content=' + JSON.stringify((r.content ?? '').slice(0, 40)));
} catch (e) {
  console.log('direct nvidia nemotron probe: ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 200));
}
process.exit(0);
