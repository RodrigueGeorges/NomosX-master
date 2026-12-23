async function main() {
  const { callLLM } = await import('../lib/llm/unified-llm');
  const t0 = Date.now();
  try {
    const r = await callLLM({
      task: 'fact_check', jsonMode: true, temperature: 0, maxTokens: 60, maxCostUsd: 0.01,
      messages: [
        { role: 'system', content: 'Return strict JSON {"answer": <number>} — nothing else.' },
        { role: 'user', content: 'What is 17+25? JSON only.' },
      ],
    });
    const fam = (r as any).effectiveFamily ?? (r as any).family;
    const ok = (r.content ?? '').includes('42');
    console.log(`fact_check probe: provider=${(r as any).provider ?? '?'} family=${fam} correct=${ok} — ${((Date.now() - t0) / 1000).toFixed(1)}s — content: ${(r.content ?? '').slice(0, 80)}`);
  } catch (e) {
    console.log(`fact_check probe FAILED: ${String((e as Error)?.message ?? e).slice(0, 200)}`);
  }
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
