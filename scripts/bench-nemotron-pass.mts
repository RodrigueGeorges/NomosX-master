/** Nemotron-only completion pass: the running bench process carries stale
 *  routing params for its nemotron stage — this pass reads the preserved
 *  mcResults and fills the nemotron arm with the fixed call shape, then
 *  computes the final 3-config table. */
import { writeFileSync, readFileSync, existsSync } from 'node:fs';

const resultsPath = 'scripts/verifier-bench-results.json';
while (!existsSync(resultsPath)) await new Promise(r => setTimeout(r, 5000));
// wait until the MC arm is complete (63 judged or process finished writing)
const bench = JSON.parse(readFileSync('scripts/verifier-bench.json', 'utf8'));
const pairs: any[] = [...bench.gold, ...bench.altered];
console.log(`waiting for MC arm on ${pairs.length} pairs…`);
for (;;) {
  const cur = JSON.parse(readFileSync(resultsPath, 'utf8'));
  const mcDone = (cur.mcResults ?? []).filter((r: any) => r?.verdict).length;
  console.log(`mc progress ${mcDone}/${pairs.length}`);
  if (mcDone >= pairs.length) break;
  await new Promise(r => setTimeout(r, 20000));
}
const cur = JSON.parse(readFileSync(resultsPath, 'utf8'));
const mcResults = cur.mcResults;

const { callLLM } = await import('../lib/llm/unified-llm');
const nemResults: Array<{ verdict: string | null; raw: string }> = pairs.map(() => ({ verdict: null, raw: '' }));
async function nemOne(i: number): Promise<void> {
  const p = pairs[i];
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await callLLM({
        task: 'fact_check', jsonMode: true, temperature: 0, maxTokens: 2000, maxCostUsd: 0.01,
        provider: 'freepool', forceEndpoint: 'openrouter', forceModel: 'nvidia/nemotron-3-ultra-550b-a55b:free', disableThinking: true,
        messages: [
          { role: 'system', content: 'You are a strict fact verifier. Decide whether the CLAIM is fully supported by the DOCUMENT alone — every number, date, actor and relationship in the claim must be stated or directly entailed by the document. Common-sense inference about well-known facts is allowed; guessing is not. Return JSON {"supported": true} or {"supported": false} — nothing else.' },
          { role: 'user', content: `DOCUMENT:\n${p.extract.slice(0, 900)}\n\nCLAIM:\n${p.claim}` },
        ],
      });
      const parsed = JSON.parse(r.content ?? '{}');
      nemResults[i] = { verdict: parsed.supported === true ? 'supported' : parsed.supported === false ? 'not_supported' : null, raw: (r.content ?? '').slice(0, 120) };
      if (nemResults[i].verdict) return;
    } catch (e) {
      nemResults[i] = { verdict: null, raw: String((e as Error)?.message ?? e).slice(0, 120) };
    }
  }
}
for (let wave = 0; wave < pairs.length; wave += 4) {
  await Promise.all([...Array(Math.min(4, pairs.length - wave)).keys()].map(k => nemOne(wave + k)));
  console.log(`nem wave ${Math.floor(wave / 4) + 1}/${Math.ceil(pairs.length / 4)} — ${nemResults.filter(r => r.verdict).length} judged`);
  writeFileSync('scripts/verifier-bench-nem.json', JSON.stringify({ nemResults }, null, 1));
}

// final table — unjudged = rejected (directive)
const verdict = (mc: any, nem: any, mode: 'mc' | 'nem' | 'and') => {
  const mcYes = mc?.verdict === 'supported';
  const nemYes = nem?.verdict === 'supported';
  if (mode === 'mc') return mcYes;
  if (mode === 'nem') return nemYes;
  return mcYes && nemYes;
};
const score = (mode: 'mc' | 'nem' | 'and') => {
  const trues = pairs.map((p, i) => ({ p, i })).filter(x => x.p.gold === 'true' && x.p.kind === 'gold');
  const falses = pairs.map((p, i) => ({ p, i })).filter(x => x.p.gold === 'false');
  const trueAcc = trues.filter(x => verdict(mcResults[x.i], nemResults[x.i], mode)).length;
  const falseRej = falses.filter(x => !verdict(mcResults[x.i], nemResults[x.i], mode)).length;
  return {
    trueAccepted: `${trueAcc}/${trues.length}`, trueRate: +(trueAcc / trues.length * 100).toFixed(1),
    falseRejected: `${falseRej}/${falses.length}`, falseRate: +(falseRej / falses.length * 100).toFixed(1),
    pass: trueAcc / trues.length >= 0.9 && falseRej / falses.length >= 0.95,
  };
};
const table = { minicheck: score('mc'), nemotron: score('nem'), bothAND: score('and') };
const detail = pairs.map((p, i) => ({
  id: p.id, gold: p.gold, kind: p.kind, mutation: p.mutation ?? null,
  claim: p.claim.slice(0, 110),
  mc: mcResults[i], nem: nemResults[i],
}));
writeFileSync('scripts/verifier-bench-final.json', JSON.stringify({ table, detail }, null, 1));
console.log('══ BENCH TABLE ══');
console.log(JSON.stringify(table, null, 1));
process.exit(0);
