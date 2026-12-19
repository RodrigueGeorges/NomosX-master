/**
 * glm-5.3 jsonMode validation (brief v13 §2) — 3 live calls through the REAL
 * production path (analyst_brief task): valid JSON output, reasoning burn
 * measured. Costs cents, saves the run.
 */
const { callLLM } = await import('../lib/llm/unified-llm');

let ok = 0;
for (let i = 0; i < 3; i++) {
  try {
    const r = await callLLM({
      task: 'analyst_brief',
      jsonMode: true,
      maxTokens: 1500,
      temperature: 0.1,
      messages: [
        { role: 'system', content: 'Reply ONLY valid JSON: {"mechanisms":["..."],"confidence":0.0}' },
        { role: 'user', content: `Probe ${i + 1}: name one mechanism linking naval asymmetry to regional power projection in the Persian Gulf. JSON only.` },
      ],
    });
    const parsed = JSON.parse(r.content);
    const valid = parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0;
    console.log(`#${i + 1}: ${valid ? 'VALID' : 'EMPTY-OBJECT'} — model=${r.model} in=${r.tokensInput} out=${r.tokensOutput} cost=$${r.costUsd} len=${r.content.length}`);
    if (valid) { ok++; console.log(`   sample: ${r.content.slice(0, 140)}`); }
  } catch (e) {
    console.log(`#${i + 1}: FAIL — ${(e as Error).message.slice(0, 160)}`);
  }
}
console.log(`\nverdict: ${ok}/3 valid JSON — ${ok === 3 ? 'CHECKLIST LINE GREEN' : 'DO NOT LAUNCH'}`);
process.exit(ok === 3 ? 0 : 1);
