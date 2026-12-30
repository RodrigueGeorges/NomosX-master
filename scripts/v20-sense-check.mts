import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const llmMod: any = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const facts: any[] = JSON.parse(readFileSync('scripts/v20-analyses-facts.json', 'utf8'));
const factList = facts.map(f => `[${f.id}] ${f.fact}`).join('\n');
const ANALYSES = [
 "Saudi Arabia will not formally join the Abraham Accords by 31 December 2027 (just over 80% likely).",
 "The Accords carried a strategic hope, above all in Washington: fear of Iran would draw Gulf capitals and Israel into a shared security order.",
 "The year 2026 tested that hope. War came, and Riyadh deepened its ties with Islamabad and added Ankara.",
 "For Palestinians, the consequence cuts both ways.",
 "Their statehood demand has regained weight because Riyadh still attaches it to recognition.",
 "But the price is now negotiated by others.",
 "This is not a break with Washington.",
 "Riyadh is adding guarantors, not replacing one. Israel is simply not among them.",
 "An Israeli assessment published in February helps explain why.",
 "Public opinion narrows the room further.",
 "In late 2022, 44% of Saudis polled accepted business contacts with Israelis.",
 "One caution: wording matters.",
 "The Accords broke that sequence.",
 "Riyadh has partly restored it.",
 "The obstacle is explicit.",
 "The new pact was used.",
 "On 7 August 2026 Riyadh concluded a joint defence agreement with Turkey and Pakistan.",
 "The Palestinian position therefore depends on a condition that Riyadh sets, and that Riyadh could one day soften.",
 "The likeliest softening is a change of words.",
 "In 2024 the ministry spoke of a recognized state.",
 "In 2026 an unnamed official speaks of a \"pathway\".",
 "That is not a new policy, but it shows where one could start.",
 "Four facts point the other way.",
 "We take these seriously, which is why accession is not a remote scenario here.",
 "But none of them meets the Saudi condition.",
 "The nuclear lever is also weaker than it looks.",
 "History advises patience too.",
 "We found no Arab state that has joined since January 2021.",
 "The ranges are wide.",
 "Our 80% sits at the top of its range, and our 17% near the bottom of its own.",
 "Treat both as judgements, not measurements.",
 "A yes to the first would move us most: we would at least double our accession estimate.",
 "A yes to the third would mean Washington had given away its main lever.",
 "A yes to the fourth would point to rupture.",
 "Pressure on Riyadh alone is unlikely to work, because the missing concession is Israeli.",
 "Decide early whether the nuclear agreement is worth more as a lever or as a deal.",
 "Waiting is affordable while other defence ties grow.",
 "Prepare now for the hard question: what wording on Palestinian statehood would be enough?",
 "Influence lies in defining the \"pathway\" before others do.",
 "Put precise, dated terms to Riyadh before any meeting with Eisenkot.",
 "Our sources include no official Palestinian document.",
 "The official Saudi statement we cite on Palestinian statehood dates from 2024, and the 2026 offer comes from an unnamed official.",
 "Polling in a monarchy may understate dissent.",
 "This note was researched, drafted and checked with AI models.",
];
const pairs = ANALYSES.map((s, i) => `### A${i + 1}\nANALYSIS: ${s}`).join('\n\n');
const resp = await callLLM({
  task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 3000, maxCostUsd: 0.08, disableThinking: true,
  messages: [
    { role: 'system', content: `You audit UNNUMBERED analysis sentences of a published note against the verified fact base below (each fact was already checked against its source extract). Flag a sentence ONLY if it: (a) asserts a factual claim about an actor, act, date or number that appears in NO fact and is not pure interpretation; (b) contradicts a fact; (c) attributes to a source a position it does not hold. Hedged interpretation, scenario reasoning, recommendations and methodological statements are ALLOWED and must not be flagged. For each sentence answer one line: "A<n>: OK" or "A<n>: FLAG — <reason>".` },
    { role: 'user', content: `VERIFIED FACTS:\n${factList}\n\n${pairs}` },
  ],
});
const text = String(resp.content ?? '');
const results: any[] = [];
ANALYSES.forEach((s, i) => {
  const m = text.match(new RegExp(`A${i + 1}\\s*:\\s*(OK|FLAG)(?:\\s*—\\s*([^\\n]+))?`, 'i'));
  const flag = m ? /FLAG/i.test(m[1]) : null;
  results.push({ n: i + 1, sentence: s, verdict: m ? m[1] : 'UNPARSED', reason: (m?.[2] ?? '').slice(0, 200) });
});
console.log(text.slice(0, 3000));
console.log('---SUMMARY---');
results.filter(r => r.verdict !== 'OK').forEach(r => console.log(r.n, r.verdict, r.reason, '|', r.sentence.slice(0, 70)));
writeFileSync('scripts/v20-sense-results.json', JSON.stringify({ raw: text, results }, null, 1));
console.log('cost', resp.costUsd ?? 0);
process.exit(0);
