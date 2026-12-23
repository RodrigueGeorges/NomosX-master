const { callLLM } = await import('../lib/llm/unified-llm');
for (const model of ['minimaxai/minimax-m3.1-flash', 'minimaxai/minimax-m2']) {
  const t0 = Date.now();
  try {
    const r = await callLLM({
      task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 120000,
      provider: 'freepool', forceEndpoint: 'nvidia', forceModel: model, disableThinking: true,
      messages: [
        { role: 'system', content: 'Answer YES or NO first token, then one sentence.' },
        { role: 'user', content: 'Is the sky blue on a clear day? YES or NO?' },
      ],
    });
    console.log(model + ': OK ' + (Date.now() - t0) + 'ms — ' + JSON.stringify((r.content ?? '').slice(0, 60)));
  } catch (e) {
    console.log(model + ': ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 150));
  }
}
process.exit(0);
