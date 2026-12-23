try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const llmMod = await imp('../lib/llm/unified-llm');
import { readFileSync } from 'fs';
const v = JSON.parse(readFileSync('scripts/v16ckpt-validated.json', 'utf8'));
const base = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const mandatory = JSON.parse(readFileSync('scripts/v16-mandatory-facts.json', 'utf8'));
const pool = [...base, ...mandatory];
const fails = Object.entries(v.results).filter(([k, r]: any) => r.reason === 'sense_unavailable').slice(0, 3);
const pairs = fails.map(([loc]) => {
  const u = v.units.find((x: any) => x.loc === loc);
  const fact = pool.find((f: any) => f.id === u.id);
  return { loc, texte: u.texte, fact };
});
const body = pairs.map((p, i) => `### PAIR ${i + 1}\nSOURCE FACT: ${p.fact.faitVerifie ?? p.fact.fait}\nPUBLISHED SENTENCE: ${p.texte}`).join('\n\n');
const resp = await llmMod.callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1200, maxCostUsd: 0.05, disableThinking: true,
  messages: [
    { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens (did not welcome -> rejected), one expert becomes consensus, modality shifts (should/would/expects becomes is/did/will in content), causality or chronology is added, intensity is amplified. EXPLICITLY ALLOWED: the date anchor the fact itself carries; past-tense conversion of the same event (editorial rule); near-synonyms that neither harden nor soften. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
    { role: 'user', content: body },
  ],
});
console.log('RAW:\n' + String(resp.content ?? ''));
process.exit(0);
