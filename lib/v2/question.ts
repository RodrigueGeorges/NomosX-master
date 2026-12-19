/**
 * v2 §1 — question verification. A judge from a family ≠ the planner
 * (deepseek vs kimi) checks the forecast question is resolvable: binary
 * or measurable, dated horizon, real-world referents. On failure the
 * caller substitutes the next radar candidate — no research is spent on
 * an unanswerable question.
 */

import { callLLM } from '../llm/unified-llm';

export interface QuestionVerdict {
  ok: boolean;
  reasons: string[];
  /** A tightened rephrasing when the question is fixable, else null. */
  refined: string | null;
  costUsd: number;
}

export async function verifyQuestion(question: string): Promise<QuestionVerdict> {
  try {
    const r = await callLLM({
      provider: 'glm', model: 'glm-4.5-air', // v13: deepseek revoked
      jsonMode: true, maxTokens: 600, temperature: 0.2,
      messages: [
        { role: 'system', content: 'You validate forecast questions. A question is OK iff it is (a) resolvable — a public source could settle it yes/no or numerically, (b) has an explicit or inferable dated horizon, (c) refers to real-world entities, not hypotheticals. If it only needs tightening (vague horizon, ambiguous term), propose a refined version instead of rejecting. Reply ONLY JSON {"ok":true|false,"reasons":["..."],"refined":"rephrased question or null"}.' },
        { role: 'user', content: `QUESTION: ${question}` },
      ],
    });
    const j = JSON.parse(r.content);
    return {
      ok: j.ok === true || typeof j.refined === 'string',
      reasons: Array.isArray(j.reasons) ? j.reasons.map(String) : [],
      refined: typeof j.refined === 'string' && j.refined !== 'null' ? j.refined : null,
      costUsd: (r as any).costUsd ?? 0,
    };
  } catch {
    // Judge unavailable — fail open: the research stage has its own
    // coverage gate and refusing every subject on a judge outage is worse.
    return { ok: true, reasons: ['question judge unavailable — fail open'], refined: null, costUsd: 0 };
  }
}
