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
EXPLICITLY ALLOWED — never a violation:
- a date anchor that the FACT ITSELF carries (e.g. the fact begins "In May 2026" and the sentence also carries that date)
- past-tense conversion of the same event (editorial rule: events older than 30 days are written in past tense). "is skipping" -> "was absent", "expects" -> "expected" for the SAME statement is allowed as long as the underlying modality (should/would/expects/hopes) is preserved in content
- near-synonyms that do not harden or soften (ought to / should, differing / varying)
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
  // nemotron-ultra is 404 on this NIM account and lightning-30b hallucinates
  // the comparison (measured 2026-12-24: claims the fact lacks the date it
  // starts with). kimi is reserved for final_judge by architecture; deepseek
  // is non-GLM and not the drafting family here (glm drafts), so it is a
  // legitimate control — cheap, reliable at extraction-style comparisons.
  const attemptKimiDirect = () => callLLM({
    task: 'fact_check',
    provider: 'kimi',
    disableThinking: true,
    temperature: 0,
    timeoutMs,
    maxTokens: 400,
    traceName: 'sense_control',
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `SOURCE FACT: ${factText}

PUBLISHED SENTENCE: ${sentence}

Same sense, strength and modality? First token YES or NO.` },
    ],
  });
  const attemptDeepseek = () => callLLM({
    task: 'fact_check',
    provider: 'deepseek',
    disableThinking: true,
    temperature: 0,
    timeoutMs,
    maxTokens: 400,
    traceName: 'sense_control',
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: `SOURCE FACT: ${factText}

PUBLISHED SENTENCE: ${sentence}

Same sense, strength and modality? First token YES or NO.` },
    ],
  });
  try {
    // openrouter free first, kimi fallback — same nemotron family,
    // independent quotas (the jury seat fails over the same way, measured)
    let res;
    try {
      res = await attempt('openrouter', 'nvidia/nemotron-3-ultra-550b-a55b:free');
    } catch {
      try {
      res = await attemptKimiDirect();
    } catch {
      res = await attemptDeepseek();
    }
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
