const { callLLM } = await import('../lib/llm/unified-llm');
const r = await callLLM({
  task: 'fact_check', jsonMode: true, temperature: 0, maxTokens: 2000, maxCostUsd: 0.02,
  provider: 'freepool', forceEndpoint: 'openrouter', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b:free', disableThinking: true,
  messages: [
    { role: 'system', content: 'You classify sentences. Return strict JSON {"classes":["fait","analyse"]} — nothing else.' },
    { role: 'user', content: 'Classify these 2 sentences:\n\n[1] The UAE normalized relations with Israel in 2020\n[2] The literature interprets this shift as pragmatic' },
  ],
});
console.log('RAW:', JSON.stringify(r.content)?.slice(0, 400), '| model:', r.model, '| cost:', r.costUsd);
process.exit(0);
