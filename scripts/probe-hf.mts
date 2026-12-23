const { callLLM } = await import('../lib/llm/unified-llm');
for (const model of ['meta-llama/Llama-3.3-70B-Instruct', 'Qwen/Qwen2.5-72B-Instruct']) {
  const t0 = Date.now();
  try {
    const r = await callLLM({
      task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02, timeoutMs: 90000,
      provider: 'freepool', forceEndpoint: 'huggingface', forceModel: model,
      messages: [
        { role: 'system', content: 'You are a strict binary judge. Answer YES or NO as the very first token, then one sentence.' },
        { role: 'user', content: 'CRITERION: the note cites its sources. NOTE: "The UAE normalized in 2020 [SRC-3]." YES or NO?' },
      ],
    });
    console.log('hf/' + model + ': OK ' + (Date.now() - t0) + 'ms — ' + JSON.stringify((r.content ?? '').slice(0, 80)));
  } catch (e) {
    console.log('hf/' + model + ': ERROR ' + (Date.now() - t0) + 'ms — ' + String((e as Error)?.message ?? e).slice(0, 110));
  }
}
process.exit(0);
