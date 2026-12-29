import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const llmMod = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
function overlapDirective(sentence: string, extractRaw: string): number {
  const extract = extractRaw.replace(/"[^"]*"|“[^”]*”/g, ' ');
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = fv.normalizeText(sentence).split(' ').map((w: string) => properSet.has(w) ? '#' : w);
  const ej = fv.normalizeText(extract).split(' ').map((w: string) => properSet.has(w) ? '#' : w).join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.includes('#')) continue;
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
const ANALYSES: Array<{ tag: string; texte: string; appuis: string[] }> = [
  { tag: 'answer2', texte: 'Palestinian diplomacy lost its collective Arab shield: the statehood demand survives only as a Saudi condition that the Israeli government rejects and that Washington now prices into the nuclear deal.', appuis: ['F60', 'F180', 'F176'] },
  { tag: 'mind1', texte: 'A further Houthi strike inside the kingdom would be the clearest early signal that the stalled normalization track is giving way to disruption.', appuis: ['F61'] },
];
const batchText = ANALYSES.map((a, i) => {
  const facts = a.appuis.map(id => { const f = base.find(x => x.id === id); return f ? `[${id}] ${f.faitVerifie ?? f.fait}` : `[${id}] MISSING`; }).join('\n');
  return `### ANALYSIS ${i + 1}\nAPPUIS FACTS:\n${facts}\nANALYSIS TEXT: ${a.texte}`;
}).join('\n\n');
const resp = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 800, maxCostUsd: 0.04, disableThinking: true,
  messages: [
    { role: 'system', content: `You audit NomosX analysis sentences against their cited supporting facts. For EACH analysis decide: does it attribute to an actor a position, an act, or a date absent from the listed appuis facts? Any factual claim inside the analysis that is not directly in the appuis is a violation. CRITICAL: check the OBJECT of every attributed position or act. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer one line per analysis: "ANALYSIS n: YES" (clean) or "ANALYSIS n: NO — <what is attributed beyond appuis>".` },
    { role: 'user', content: batchText },
  ],
});
const text = String(resp.content ?? '');
ANALYSES.forEach((a, i) => {
  const m = text.match(new RegExp(`ANALYSIS\\s+${i + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
  console.log(`${a.tag} -> ${m ? m[1] : 'UNPARSED'} ${m?.[2] ?? ''}`);
});
process.exit(0);
