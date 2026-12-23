/** Sense/strength/modality control (point 2, directive 2026-12-24): MiniCheck
 *  passes strength hardening ("did not welcome" -> "rejected" at p_yes 0.95)
 *  and impossible causality (1962 "rooted in" 1973 at 0.65). A non-GLM LLM
 *  control — nemotron, independent family — answers whether sentence and fact
 *  carry the SAME sense, strength and modality. Blocking costs little;
 *  missing it costs the note. */
import { callLLM } from '../llm/unified-llm';

const SYSTEM = `You compare a PUBLISHED SENTENCE against its SOURCE FACT. Decide whether the sentence has the same sense, the same strength and the same modality as the fact. Answer NO if ANY of these differs:
- modality: should/would/could/might/appears/seems in the fact becomes is/are/were/did/will in the sentence, or the reverse
- strength: a soft stance in the fact (did not welcome, was cool to, declined to endorse, stopped short) becomes hard in the sentence (rejected, opposed, refused, condemned), or the reverse
- causality or chronology: the sentence asserts a cause, a sequence or a temporal anchor the fact does not support (including impossible chronology)
- intensity: the sentence amplifies (one of the most, unprecedented, historic, crucial) beyond the fact
- scope: one expert/official becomes experts/consensus/officials in the sentence
Answer YES only when sense, strength and modality all match. The first token of your reply is the single word YES or NO, then one short justification sentence.`;

export interface SenseControlResult {
  pass: boolean;
  reason: string;
  errored?: boolean;
  costUsd?: number;
}

export async function llmSenseControl(
  sentence: string,
  factText: string,
  timeoutMs = 120_000,
): Promise<SenseControlResult> {
  const attempt = (endpoint: string, model: string) => callLLM({
    task: 'fact_check',
    provider: 'freepool',
    forceEndpoint: endpoint,
    forceModel: model,
    disableThinking: true,
    temperature: 0,
    timeoutMs,
    maxTokens: 400,
    traceName: 'sense_control',
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `SOURCE FACT: ${factText}\n\nPUBLISHED SENTENCE: ${sentence}\n\nSame sense, strength and modality? First token YES or NO.` },
    ],
  });
  try {
    // openrouter free first, nvidia NIM fallback — same nemotron family,
    // independent quotas (the jury seat fails over the same way, measured)
    let res;
    try {
      res = await attempt('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free');
    } catch {
      res = await attempt('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b');
    }
    const text = (res.content || '').trim();
    const m = text.match(/^(YES|NO)(?![a-z])/i);
    if (!m) return { pass: false, reason: 'unparseable: ' + text.slice(0, 80), errored: true, costUsd: res.costUsd ?? 0 };
    return {
      pass: m[1].toUpperCase() === 'YES',
      reason: text.replace(/^(YES|NO)(?![a-z])[.:—–\-\s]*/i, '').slice(0, 200) || m[1].toUpperCase(),
      costUsd: res.costUsd ?? 0,
    };
  } catch (err) {
    // fail-open on infrastructure: the control is additive to MiniCheck — an
    // unavailable control never blocks a sentence MiniCheck already passed.
    // The error is recorded so the report counts uncontrollable sentences.
    return { pass: true, reason: 'control_unavailable: ' + (err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120)), errored: true, costUsd: 0 };
  }
}
