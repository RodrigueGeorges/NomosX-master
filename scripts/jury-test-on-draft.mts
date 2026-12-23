/** Real jury + final-judge test on the ef-draft (directive point 5):
 *  preflight seat availability first, then the full jury, then the final judge. */
import { writeFileSync, readFileSync } from 'node:fs';

const draft = JSON.parse(readFileSync('scripts/fact-chain-c-draft.json', 'utf8'));
const { preflightJuryAvailability, judgeBinaryCriteriaJury } = await import('../lib/agent/binary-criteria-judge');

console.log('── preflight jury availability ──');
const pre = await preflightJuryAvailability();
console.log('families:', pre.independentFamilies, '| required calls/run:', pre.requiredCallsPerRun, '| launchable:', pre.launchable);
for (const s of pre.seats) {
  console.log('  ' + s.label + ': ' + (s.ok ? 'OK' : 'DEAD') + ' ' + s.latencyMs + 'ms' + (s.usedFallback ? ' (fallback)' : '') + (s.error ? ' — ' + s.error.slice(0, 90) : ''));
}
const out: any = { preflight: { ...pre, seats: pre.seats } };
if (!pre.launchable) {
  console.log('JURY NOT LAUNCHABLE — fewer than 2 independent families answer');
  writeFileSync('scripts/v13-jury-report-v2.json', JSON.stringify({ ...out, aborted: true }, null, 1));
  process.exit(0);
}

console.log('── jury on draft ──');
const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
const question = frozen.question ?? frozen.frozenContext?.question ?? 'Saudi-Israel normalization';
const t0 = Date.now();
const jury = await judgeBinaryCriteriaJury({
  html: draft.text, question, producerFamily: 'glm' as any, runId: 'fact-chain-test',
});
out.jury = {
  wallSeconds: +((Date.now() - t0) / 1000).toFixed(1),
  passedCount: jury.passedCount, total: jury.total, allPassed: jury.allPassed,
  costUsd: jury.costUsd, error: jury.error ?? null,
  members: (jury.members ?? []).map((m: any) => ({
    provider: m.judgeProvider ?? '?', family: m.judgeFamily ?? '?',
    valid: !m.error && (m.criteria?.length ?? 0) > 0,
    passed: m.passedCount ?? 0, error: m.error ?? null,
  })),
};
console.log('jury: ' + jury.passedCount + '/' + jury.total + ' — ' + ((Date.now() - t0) / 1000).toFixed(0) + 's — ' + (jury.error ?? 'statued'));
for (const m of out.jury.members) console.log('  seat ' + m.provider + '/' + m.family + ': ' + (m.valid ? m.passed + '/8 valid' : 'INVALID — ' + m.error));
writeFileSync('scripts/v13-jury-report-v2.json', JSON.stringify(out, null, 1));

if (!jury.error) {
  console.log('── final judge ──');
  const { callLLM } = await import('../lib/llm/unified-llm');
  const plainText = draft.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 24000);
  const t1 = Date.now();
  try {
    const verdict = await callLLM({
      task: 'final_judge', jsonMode: true, temperature: 0.1, maxTokens: 400, maxCostUsd: 0.05,
      messages: [
        { role: 'system', content: 'You are the senior editor of a forecasting think tank making the final publication decision on ONE candidate note. Judge strictly:\n- Coherence: does the analysis support the stated thesis end-to-end?\n- Position match: does the published probability/verdict match the reasoning?\n- Unsupported claims: any numeric claim or probability asserted without evidence?\nReturn JSON: {"publishable": true|false, "reason": "<one sentence>", "fatalIssue": "<the single worst defect or empty>"}' },
        { role: 'user', content: 'QUESTION: ' + question + '\n\nNOTE (final artifact):\n' + plainText },
      ],
    });
    let parsed: any = null;
    try { parsed = JSON.parse(verdict.content || '{}'); } catch { /* invalid json */ }
    out.finalJudge = {
      wallSeconds: +((Date.now() - t1) / 1000).toFixed(1),
      provider: verdict.provider ?? null, model: verdict.model ?? null,
      jsonValid: parsed !== null, publishable: parsed?.publishable ?? null,
      reason: String(parsed?.reason ?? '').slice(0, 200),
      fatalIssue: String(parsed?.fatalIssue ?? '').slice(0, 200),
      costUsd: verdict.costUsd ?? 0,
    };
    console.log('final judge: publishable=' + out.finalJudge.publishable + ' json=' + out.finalJudge.jsonValid + ' — ' + out.finalJudge.wallSeconds + 's $' + (out.finalJudge.costUsd ?? 0).toFixed(4));
    console.log('reason:', out.finalJudge.reason);
  } catch (e) {
    out.finalJudge = { error: String((e as Error)?.message ?? e).slice(0, 300) };
    console.error('final judge failed:', (e as Error)?.message ?? e);
  }
}
writeFileSync('scripts/v13-jury-report-v2.json', JSON.stringify(out, null, 1));
process.exit(0);
