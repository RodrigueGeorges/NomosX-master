/**
 * Verifier bench runner (directive 2026-12-23): three configurations compared
 * on the same 63 pairs (28 true gold + 5 false gold + 30 altered):
 *   A. MiniCheck alone
 *   B. Nemotron 3 Ultra alone (never GLM — verifier independence)
 *   C. both-AND (accepted only when both say yes)
 * Target: ≥90% true accepted, ≥95% false rejected. Unjudged = rejected.
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  const bench = JSON.parse(readFileSync('scripts/verifier-bench.json', 'utf8'));
  const pairs: any[] = [...bench.gold, ...bench.altered];
  console.log(`bench: ${pairs.length} pairs (${bench.gold.filter((x: any) => x.gold === 'true').length} true gold, ${bench.gold.filter((x: any) => x.gold === 'false').length} false gold, ${bench.altered.length} altered)`);

  // ── A. MiniCheck — batches of 4 with halving retry, index-keeping ──
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  const mcResults: Array<{ verdict: string | null; p_yes: number | null }> = new Array(pairs.length).fill({ verdict: null, p_yes: null });
  async function mcSlice(idxs: number[]): Promise<void> {
    const mc = await minicheckCheck(idxs.map(i => ({ claim: pairs[i].claim, document: pairs[i].extract.slice(0, 1000) })));
    if (mc?.results && mc.results.length >= idxs.length) {
      idxs.forEach((pi, k) => { mcResults[pi] = { verdict: mc.results[k]?.label ?? null, p_yes: pYes(mc.results[k]) }; });
      return;
    }
    if (idxs.length === 1) return;
    const mid = Math.ceil(idxs.length / 2);
    await mcSlice(idxs.slice(0, mid));
    await mcSlice(idxs.slice(mid));
  }
  console.log('── MiniCheck pass ──');
  for (let b = 0; b < pairs.length; b += 4) {
    await mcSlice([...Array(Math.min(4, pairs.length - b)).keys()].map(k => b + k));
    const done = mcResults.filter(r => r.verdict).length;
    console.log(`mc batch ${Math.floor(b / 4) + 1}/${Math.ceil(pairs.length / 4)} — ${done}/${pairs.length} judged`);
    writeFileSync('scripts/verifier-bench-results.json', JSON.stringify({ mcResults }, null, 1));
  }

  // ── B. Nemotron 3 Ultra — strict entailment judge, concurrency 4 ──
  console.log('── Nemotron pass ──');
  const { callLLM } = await import('../lib/llm/unified-llm');
  const nemResults: Array<{ verdict: 'supported' | 'not_supported' | null; raw: string }> = new Array(pairs.length).fill(null).map(() => ({ verdict: null, raw: '' }));
  async function nemOne(i: number): Promise<void> {
    const p = pairs[i];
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
    } catch (e) {
      nemResults[i] = { verdict: null, raw: String((e as Error)?.message ?? e).slice(0, 120) };
    }
  }
  for (let wave = 0; wave < pairs.length; wave += 4) {
    await Promise.all([...Array(Math.min(4, pairs.length - wave)).keys()].map(k => nemOne(wave + k)));
    const done = nemResults.filter(r => r.verdict).length;
    console.log(`nem wave ${Math.floor(wave / 4) + 1}/${Math.ceil(pairs.length / 4)} — ${done}/${pairs.length} judged`);
    writeFileSync('scripts/verifier-bench-results.json', JSON.stringify({ mcResults, nemResults }, null, 1));
  }

  // ── C. scoring — unjudged counts as rejected (directive) ──
  const verdict = (mc: any, nem: any, mode: 'mc' | 'nem' | 'and') => {
    const mcYes = mc?.verdict === 'supported';
    const nemYes = nem?.verdict === 'supported';
    if (mode === 'mc') return mc?.verdict == null ? false : mcYes;
    if (mode === 'nem') return nem?.verdict == null ? false : nemYes;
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
    andAccepted: verdict(mcResults[i], nemResults[i], 'and'),
  }));
  writeFileSync('scripts/verifier-bench-final.json', JSON.stringify({ table, detail }, null, 1));
  console.log('\n══ BENCH TABLE ══');
  console.log(JSON.stringify(table, null, 1));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
