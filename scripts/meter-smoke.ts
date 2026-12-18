import { beginCostScope, getCostScope, callLLM } from '../lib/llm/unified-llm';
async function main() {
  beginCostScope('smoke-meter');
  try {
    const res = await callLLM({
      messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      task: 'query_enhancement' as any,
      maxTokens: 50,
      provider: 'glm' as any,
    } as any);
    console.log('call ok, cost:', res.costUsd);
  } catch (e: any) {
    console.log('call failed:', e.message?.slice(0, 100));
  }
  const s = getCostScope('smoke-meter');
  console.log('METER:', JSON.stringify({ total: s.totalUsd, calls: s.calls, byProvider: s.byProvider }));
}
main();
