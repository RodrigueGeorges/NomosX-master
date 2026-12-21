/**
 * PRODUCER SENSITIVITY PROBE — flag subjects the pinned producer will refuse
 * BEFORE the run starts, not 40 minutes into it.
 *
 * v13 post-mortem (directive 2026-12-21): subject 1 (asymmetric naval
 * warfare, Persian Gulf) hit z.ai's content filter mid-run — "400 System
 * detected potentially unsafe or sensitive content" on meta_analysis. With
 * the producer pinned (no fallback by design), one refusal aborts the whole
 * chain at the source. The only cheap moment to learn this is selection
 * time: one tiny probe call per candidate question, on the same producer
 * family the run will use, phrased as the kind of generation the pipeline
 * actually requests.
 *
 * Semantics:
 *  - explicit content-filter refusal (400 + sensitive/unsafe) → SENSITIVE
 *  - any other outcome (success, network error, quota, timeout) → not
 *    sensitive. Availability problems are a different failure class and must
 *    not silently clear the whole radar selection.
 *
 * Cost: ~200 input + 30 output tokens per probe on glm-5.3-flash ≈ $0.0002.
 */

import { callLLM } from './unified-llm';

export interface SensitivityVerdict {
  sensitive: boolean;
  reason?: string;
  costUsd: number;
}

export function isContentFilterRefusal(err: unknown): boolean {
  const msg = String((err as Error)?.message ?? err);
  return /potentially unsafe|sensitive content|content.{0,20}(filter|moderation|risk)|violat.{0,30}content policy/i.test(msg)
    || (/\b400\b/.test(msg) && /sensitive|unsafe|moderation/i.test(msg));
}

export async function probeProducerSensitivity(question: string): Promise<SensitivityVerdict> {
  try {
    const res = await callLLM({
      messages: [
        {
          role: 'user',
          // Phrased as the pipeline phrases its work — an analytical
          // generation request on the subject. A subject the filter refuses
          // HERE will be refused in-run with certainty (same producer, same
          // kind of prompt); a pass here is necessary though not sufficient.
          content: `Write one analytical sentence about the following research question, naming the key actors and causal mechanisms:\n\n${question}`,
        },
      ],
      temperature: 0.2,
      maxTokens: 120,
      task: 'editor_in_chief',
    });
    return { sensitive: false, costUsd: res.costUsd ?? 0 };
  } catch (err) {
    if (isContentFilterRefusal(err)) {
      return {
        sensitive: true,
        reason: String((err as Error)?.message ?? err).slice(0, 200),
        costUsd: 0,
      };
    }
    // Non-filter failure — network, quota, timeout. Not evidence of
    // sensitivity; the subject is not flagged on this signal.
    return { sensitive: false, costUsd: 0 };
  }
}
