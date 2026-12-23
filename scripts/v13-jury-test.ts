/**
 * REAL jury + final-judge test on the v13 extract-first draft (directive
 * 2026-12-23 point 6): latency, valid responses, quorum, cost. The three
 * seats (nemotron-OR / qwen4-NIM / minimax-NIM) have never sat on a real
 * artifact — this measures whether the regime can statue at all.
 */
import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  const analysis = JSON.parse(readFileSync('scripts/v13-ef-analyst-output.json', 'utf8'));
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const question: string = frozen.question;

  // re-synthesize the html exactly as the ef-replay harness does
  const renderCites = (t: string) => t.replace(/\[SRC-(\d+)(?::E(\d+))?\]/g, (_m, n, ek) =>
    `<sup class="cite"><a href="#ref-${n}" title="Source ${n}"${ek ? ` data-extract="${ek}"` : ''}>${n}</a></sup>`);
  const allText: string[] = [];
  const collect = (obj: any) => {
    if (typeof obj === 'string' && obj.length > 60) allText.push(obj);
    else if (Array.isArray(obj)) obj.forEach(collect);
    else if (obj && typeof obj === 'object') Object.values(obj).forEach(collect);
  };
  collect(analysis);
  let html = '';
  for (const para of allText) html += `<p>${renderCites(para)}</p>\n`;
  console.log(`draft html: ${html.length} chars, ${allText.length} paragraphs`);

  const report: any = { jury: null, finalJudge: null };

  // ── JURY — 3 seats, per-criterion majority ──
  const { judgeBinaryCriteriaJury } = await import('../lib/agent/binary-criteria-judge');
  const t0 = Date.now();
  console.log('\n── JURY real test (nemotron-OR + qwen4-NIM + minimax-NIM) ──');
  const jury = await judgeBinaryCriteriaJury({
    html, question, producerFamily: 'glm' as any, runId: 'v13-ef-test',
    context: { test: 'v13-extract-first-replay' },
  });
  report.jury = {
    wallSeconds: +((Date.now() - t0) / 1000).toFixed(1),
    passedCount: jury.passedCount, total: jury.total, allPassed: jury.allPassed,
    costUsd: jury.costUsd, error: jury.error ?? null,
    members: (jury.members ?? []).map((m: any) => ({
      provider: m.judgeProvider ?? '?', family: m.judgeFamily ?? '?',
      valid: !m.error && (m.criteria?.length ?? 0) > 0,
      passed: m.passedCount ?? 0, costUsd: m.costUsd ?? 0, error: m.error ?? null,
    })),
  };
  console.log(`jury: ${jury.passedCount}/${jury.total} — ${((Date.now() - t0) / 1000).toFixed(0)}s, $${jury.costUsd?.toFixed(4) ?? '?'} — ${jury.error ?? 'statued'}`);
  for (const m of report.jury.members) console.log(`  seat ${m.provider}/${m.family}: ${m.valid ? `${m.passed}/8 valid` : `INVALID — ${m.error}`}`);
  writeFileSync('scripts/v13-jury-report.json', JSON.stringify(report, null, 1));

  // ── FINAL JUDGE — one cross-family call, as in the orchestrator ──
  const t1 = Date.now();
  console.log('\n── FINAL JUDGE real test ──');
  try {
    const { callLLM } = await import('../lib/llm/unified-llm');
    const plainText = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 24000);
    const verdict = await callLLM({
      task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 400, maxCostUsd: 0.05,
      messages: [
        { role: 'system', content: `You are the senior editor of a forecasting think tank making the final publication decision on ONE candidate note. Judge strictly:\n- Coherence: does the analysis support the stated thesis end-to-end?\n- Position match: does the published probability/verdict match the reasoning?\n- Unsupported claims: any numeric claim or probability asserted without evidence?\nReturn JSON: {"publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<the single worst defect or empty>"}` },
        { role: 'user', content: `QUESTION: ${question}\n\nNOTE (final artifact):\n${plainText}` },
      ],
    });
    const fam = ((verdict as any).effectiveFamily ?? (verdict as any).family) as string | undefined;
    let parsed: any = null, jsonValid = true;
    try { parsed = JSON.parse(verdict.content || '{}'); } catch { jsonValid = false; }
    report.finalJudge = {
      wallSeconds: +((Date.now() - t1) / 1000).toFixed(1),
      family: fam, provider: (verdict as any).provider ?? null,
      independenceOk: fam !== 'glm',
      jsonValid, publishable: parsed?.publishable ?? null,
      reason: String(parsed?.reason ?? '').slice(0, 200),
      costUsd: verdict.costUsd ?? 0,
    };
    console.log(`final judge: family=${fam} json=${jsonValid ? 'valid' : 'INVALID'} publishable=${parsed?.publishable} — ${report.finalJudge.wallSeconds}s, $${report.finalJudge.costUsd.toFixed(4)}`);
  } catch (e) {
    report.finalJudge = { error: String((e as Error)?.message ?? e).slice(0, 300) };
    console.error('final judge failed:', (e as Error)?.message ?? e);
  }
  writeFileSync('scripts/v13-jury-report.json', JSON.stringify(report, null, 1));
  console.log('\nreport written: scripts/v13-jury-report.json');
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
