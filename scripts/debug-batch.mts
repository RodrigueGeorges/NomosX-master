try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const llmMod = await imp('../lib/llm/unified-llm');
const resp = await llmMod.callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1200, maxCostUsd: 0.05, disableThinking: true,
  messages: [
    { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens (did not welcome -> rejected), one expert becomes consensus, modality shifts, causality or chronology is added, intensity is amplified. EXPLICITLY ALLOWED: the date anchor the fact itself carries; past-tense conversion of the same event; near-synonyms. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
    { role: 'user', content: `### PAIR 1\nSOURCE FACT: In May 2026, Trump is linking an Iran peace deal to the Abraham Accords\nPUBLISHED SENTENCE: In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.\n\n### PAIR 2\nSOURCE FACT: Iran and Turkey did not welcome the normalization.\nPUBLISHED SENTENCE: Iran and Turkey rejected the normalization.` },
  ],
});
console.log('RAW RESPONSE:\n' + String(resp.content ?? ''));
process.exit(0);
