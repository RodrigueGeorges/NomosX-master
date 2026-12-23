/** Direct probe of each jury seat: one minimal criterion call per seat,
 *  capturing the exact error/empty-content behavior that produced
 *  "all criterion calls errored" and the missing votes. */
import { writeFileSync } from 'node:fs';

const { callLLM } = await import('../lib/llm/unified-llm');
const { DEFAULT_JURY_SEATS } = await import('../lib/agent/binary-criteria-judge');

const report: any[] = [];
for (const seat of DEFAULT_JURY_SEATS) {
  const t0 = Date.now();
  try {
    const r = await callLLM({
      task: 'fact_check', temperature: 0, maxTokens: 2000, maxCostUsd: 0.02,
      provider: seat.provider as any,
      ...(seat.forceEndpoint ? { forceEndpoint: seat.forceEndpoint } : {}),
      ...(seat.forceModel ? { forceModel: seat.forceModel } : {}),
      ...(seat.disableThinking ? { disableThinking: seat.disableThinking } : {}),
      messages: [
        { role: 'system', content: 'You are a strict binary judge. Answer YES or NO as the very first token, then one sentence.' },
        { role: 'user', content: 'CRITERION: the note cites its sources. NOTE: "The UAE normalized relations with Israel in 2020 [SRC-3]." YES or NO?' },
      ],
    });
    report.push({
      seat: seat.label, ok: true, ms: Date.now() - t0,
      contentLen: (r.content ?? '').length,
      contentHead: (r.content ?? '').slice(0, 150),
      model: r.model, costUsd: r.costUsd,
    });
    console.log(seat.label + ': OK ' + (r.content ?? '').length + ' chars in ' + (Date.now() - t0) + 'ms — head: ' + JSON.stringify((r.content ?? '').slice(0, 80)));
  } catch (e) {
    report.push({ seat: seat.label, ok: false, ms: Date.now() - t0, error: String((e as Error)?.message ?? e).slice(0, 300) });
    console.log(seat.label + ': ERROR — ' + String((e as Error)?.message ?? e).slice(0, 200));
  }
}
writeFileSync('scripts/jury-seat-probe.json', JSON.stringify(report, null, 1));
process.exit(0);
