try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const llmMod = await imp('../lib/llm/unified-llm');
const callLLM = llmMod.callLLM;
// the two mandated rejection cases (point 4)
const items = [
  { texte: 'Linking an Iran settlement to universal accession subordinates the Palestinian file, which is precisely the ordering that Iran and Turkey publicly reject.', appuis: ['F45', 'F1'] },
  { texte: 'Once formalized, clandestine coordination translated directly into defense procurement, intelligence sharing, and interoperable military training.', appuis: ['F21', 'F36'] },
  { texte: 'The unified front was replaced by state-by-state arrangements, dissolving leverage that had made recognition conditional on a settlement.', appuis: ['F24', 'F48'] },
];
const facts = {
  F45: 'Countries such as Iran and Turkey did not welcome the normalization situation between Israel and the Arab states, as it ignored what mattered to the Palestinians',
  F1: 'In May 2026, Trump is linking an Iran peace deal to the Abraham Accords',
  F21: 'Since the onset of the 21st century, Saudi Arabia and Israel have clandestinely engaged in political and economic cooperation to counter Iran-led Shiite organizations',
  F36: 'Normalization provided Gulf states with access to Israeli defense technologies and intelligence capabilities',
  F24: 'The Abraham Accords were signed in 2020, marking normalization of relations between Israel and several Arab states',
  F48: "The Arab League adopted the Khartoum Resolution which expressed the 'Three No's'",
};
const batch = items.map((it, i) => `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${it.appuis.map(id => `[${id}] ${(facts as any)[id]}`).join('\n')}\nANALYSIS TEXT: ${it.texte}`).join('\n\n');
const resp = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1500, maxCostUsd: 0.05, disableThinking: true,
  messages: [
    { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act — an actor who rejects X in the appuis cannot be described as rejecting Y in the analysis unless the appuis say so (e.g. 'did not welcome normalization' does NOT support 'publicly reject the linkage'); 'access to defense technologies' does NOT support 'interoperable military training' as a realized act. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
    { role: 'user', content: batch },
  ],
});
console.log(String(resp.content ?? '').slice(0, 900));
console.log('cost $', resp.costUsd);
process.exit(0);
