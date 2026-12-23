const { callLLM } = await import('../lib/llm/unified-llm');
for (const [endpoint, model] of [
  ['nvidia', 'nvidia/nemotron-3-ultra-550b-a55b'],
  ['nvidia', 'nvidia/llama-3.3-nemotron-super-49b-v1'],
  ['openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free'],
] as const) {
  const t0 = Date.now();
  try {
    const r = await callLLM({
      task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 60000,
      provider: 'freepool', forceEndpoint: endpoint, forceModel: model, disableThinking: true,
      messages: [
        { role: 'system', content: 'Return strict JSON {"ok": true} — nothing else.' },
        { role: 'user', content: 'ping' },
      ],
    });
    console.log(endpoint + '/' + model + ': OK ' + (Date.now() - t0) + 'ms — ' + JSON.stringify((r.content ?? '').slice(0, 60)));
  } catch (e) {
    console.log(endpoint + '/' + model + ': ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 130));
  }
}
process.exit(0);
