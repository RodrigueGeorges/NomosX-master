try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const llmMod = await imp('../lib/llm/unified-llm');
const fact = 'In May 2026, Trump and his top diplomat Marco Rubio have offered varying assessments of the timing of a deal to end the Iran war';
const sent = 'In May 2026, Trump and his top diplomat Marco Rubio gave differing assessments of when a deal to end the Iran war might come.';
const r = await llmMod.callLLM({
  task: 'analysis', providerHint: 'kimi', temperature: 0, maxTokens: 200, maxCostUsd: 0.02, disableThinking: true,
  messages: [
    { role: 'system', content: 'You compare a RESTATEMENT against a SOURCE FACT. Answer YES only if the restatement preserves the same sense, same strength, and same modality (certainty, hedging, tense framing). A hardening, weakening, modality change, or meaning shift must answer NO. Answer only YES or NO plus one short reason.' },
    { role: 'user', content: `SOURCE FACT: ${fact}\n\nRESTATEMENT: ${sent}\n\nSame sense, strength, modality?` },
  ],
});
console.log('kimi sense:', String(r.content ?? '').slice(0, 200), '| $', r.costUsd);
process.exit(0);
