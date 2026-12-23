process.env.NOMOSX_FREEPOOL_ENDPOINT_TIMEOUT_MS = '300000';
const results: any[] = [];
async function probe(model: string): Promise<void> {
  for (let k = 0; k < 2; k++) {
    const t = Date.now();
    try {
      const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + (process.env.NVIDIA_API_KEY ?? ''), 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Return exactly this JSON: {"pass": true, "reason": "ok"}' }], max_tokens: 2000, temperature: 0 }),
        signal: AbortSignal.timeout(280000),
      });
      if (!r.ok) { results.push({ model, try: k, error: 'HTTP ' + r.status, latencyMs: Date.now() - t }); continue; }
      const j: any = await r.json();
      const content = j?.choices?.[0]?.message?.content ?? '';
      const hasJson = /\{[\s\S]*"pass"[\s\S]*\}/.test(content);
      results.push({ model, try: k, ok: hasJson, latencyMs: Date.now() - t, len: content.length });
    } catch (e) {
      results.push({ model, try: k, error: e instanceof Error ? e.message.slice(0, 120) : 'err', latencyMs: Date.now() - t });
    }
    console.log(model, 'try', k, JSON.stringify(results[results.length - 1]));
  }
}
await probe('google/gemma-3-12b-it');
await probe('stepfun-ai/step-5-preview');
const { writeFileSync } = await import('fs');
writeFileSync('scripts/juror3-probe.json', JSON.stringify(results, null, 1));
