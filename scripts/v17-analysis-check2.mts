import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const llmMod = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const ANALYSES: Array<{ tag: string; texte: string; appuis: string[] }> = [
  { tag: 'a0', texte: 'Normalization has pushed regional security architecture away from a unified Arab front against Israel and toward an Israel-aligned grouping Washington aims to build against Iran.', appuis: ['F48', 'F24', 'F30', 'F36'] },
  { tag: 'a1', texte: 'Palestinian diplomacy has seen its collective Arab shield weaken: the statehood demand now runs through a Saudi condition that Israel\'s government rejects, while Washington makes the kingdom\'s nuclear pact contingent on normalization.', appuis: ['F60', 'F180', 'F176', 'F177'] },
  { tag: 'b0', texte: 'The regional security order has been inverted in doctrine if not yet in fact: the collective refusal toward Israel gave way to a normalization project Washington is pushing to assemble Arab states and Israel against Iran.', appuis: ['F48', 'F24', 'F30'] },
  { tag: 'c0', texte: 'Two assets still sustain Palestinian diplomacy: Gulf funding and a regional public that overwhelmingly backs a more active Arab peacemaking role.', appuis: ['F54', 'F112'] },
];
const batchText = ANALYSES.map((a, i) => {
  const facts = a.appuis.map(id => { const f = base.find(x => x.id === id); return f ? `[${id}] ${f.faitVerifie ?? f.fait}` : `[${id}] MISSING`; }).join('\n');
  return `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${facts}\nANALYSIS TEXT: ${a.texte}`;
}).join('\n\n');
const resp = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 800, maxCostUsd: 0.04, disableThinking: true,
  messages: [
    { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act. Hedged interpretation ("aims to", "if not yet in fact", "has been pushed toward") is acceptable when the appuis support the direction; categorical claims of accomplished fact are not. Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
    { role: 'user', content: batchText },
  ],
});
const text = String(resp.content ?? ''); console.log('RAW:',text.slice(0,900));
ANALYSES.forEach((a, i) => {
  const m = text.match(new RegExp(`ANALYSIS\s+${i + 1}\s*:\s*(YES|NO)(?:\s*—\s*([^\n]+))?`, 'i'));
  console.log(`${a.tag} -> ${m ? m[1] : 'UNPARSED'} ${m?.[2] ?? ''}`);
});
process.exit(0);
