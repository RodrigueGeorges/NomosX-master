import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const llmMod = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const fact = (id: string) => base.find(f => f.id === id);
const PAIRS = [
  { id: 'F200', texte: 'The Washington Institute Policy Note 168 poll was fielded October 4-26, 2026, in face-to-face nationally representative surveys.' },
  { id: 'F207', texte: 'Margins of error by country ranged ±3.12 to ±3.15 points at 95% confidence, on samples of 1,000 respondents.' },
  { id: 'F201', texte: 'In that survey, the share identifying Iran as an enemy reached a majority in every country polled except Bahrain (67-83%).' },
  { id: 'F36', texte: 'Normalization opened Israeli defense and intelligence capabilities to Gulf states.' },
  { id: 'F184', texte: 'Saudi Arabia indicated readiness to host talks between Prime Minister Gadi Eisenkot and Palestinian Authority President Mahmoud Abbas on a two-state pathway in exchange for Arab normalization with Israel.' },
  { id: 'F204', texte: 'The memorandum collapsed in July 2026 after Iran attacked shipping in the Strait of Hormuz.' },
];
const body = PAIRS.map((p, i) => {
  const f = fact(p.id);
  return `### PAIR ${i + 1}\nSOURCE FACT: ${f?.faitVerifie ?? f?.fait}\nPUBLISHED SENTENCE: ${p.texte}`;
}).join('\n\n');
const resp = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 1200, maxCostUsd: 0.05, disableThinking: true,
  messages: [
    { role: 'system', content: `For each pair decide whether the published sentence has the same sense, strength and modality as the source fact. Answer NO if: soft stance hardens, one expert becomes consensus, modality shifts, causality or chronology is added, intensity is amplified, or a hedge/range is collapsed. EXPLICITLY ALLOWED: the date anchor the fact carries; past-tense conversion; near-synonyms that neither harden nor soften; dropping secondary detail while keeping the core claim. Answer one line per pair: "PAIR n: YES" or "PAIR n: NO — <reason>".` },
    { role: 'user', content: body },
  ],
});
const text = String(resp.content ?? '');
PAIRS.forEach((p, i) => {
  const m = text.match(new RegExp(`PAIR\\s+${i + 1}\\s*:\\s*(YES|NO)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
  console.log(`${p.id} -> ${m ? m[1] : 'UNPARSED'} ${m?.[2] ?? ''}`);
});
// attribution check for rewritten c/p0 thesis
const f2 = ['F148', 'F149', 'F150'].map(id => fact(id)).filter(Boolean);
const th = "The initiative bundles withdrawal, a Palestinian state with East Jerusalem as capital, and normal relations into one package — the architecture any later bilateral normalization would have to engage.";
const factsList = f2.map(f => `[${f.id}] ${f.faitVerifie ?? f.fait}`).join('\n');
const resp2 = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 500, maxCostUsd: 0.03, disableThinking: true,
  messages: [
    { role: 'system', content: `You audit an analysis sentence against its cited supporting facts. Does it attribute to an actor a position, an act, or a date absent from the appuis? Any factual claim not directly in the appuis is a violation. Distinguish unattributed interpretation (fine) from attributed fact (must be in appuis). Answer "YES" or "NO — <reason>".` },
    { role: 'user', content: `APPUIS FACTS:\n${factsList}\n\nANALYSIS TEXT: ${th}` },
  ],
});
console.log('thesis ->', String(resp2.content ?? '').slice(0, 200));
process.exit(0);
