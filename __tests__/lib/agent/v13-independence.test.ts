/**
 * v13 independence (directive 2026-12-19) — the configuration invariants of
 * the glm-producer regime, asserted statically AND from the live tables:
 *   - producer = GLM (analyst pinned, no fallback)
 *   - jury = nemotron/qwen4/minimax, ZERO glm (self-judgment), zero kimi
 *   - final judge = kimi, and kimi serves nothing else
 *   - deepseek appears in no call chain
 */
import { readFileSync } from 'fs';
import { DEFAULT_JURY_SEATS, seatFamily } from '../../../lib/agent/binary-criteria-judge';
import { PRODUCER_PINNED_TASKS } from '../../../lib/llm/unified-llm';

describe('v13 independence — glm producer regime', () => {
  const routingSrc = readFileSync('lib/llm/unified-llm.ts', 'utf8');

  it('analyst tasks pin glm-5.3 (GLM_WRITER), both producer roles', () => {
    expect(routingSrc).toMatch(/analyst_brief:\s*\{\s*provider:\s*"glm",\s*model:\s*GLM_WRITER/);
    expect(routingSrc).toMatch(/strategic_analyst:\s*\{\s*provider:\s*"glm",\s*model:\s*GLM_WRITER/);
    expect(PRODUCER_PINNED_TASKS.has('analyst_brief')).toBe(true);
    expect(PRODUCER_PINNED_TASKS.has('strategic_analyst')).toBe(true);
  });

  it('jury seats are exactly nemotron/qwen4/minimax — no glm, no kimi, no deepseek', () => {
    expect(DEFAULT_JURY_SEATS).toHaveLength(3);
    const fams = DEFAULT_JURY_SEATS.map(seatFamily).sort();
    expect(fams).toEqual(['minimax', 'nemotron', 'qwen']);
    for (const seat of DEFAULT_JURY_SEATS) {
      expect(seat.provider).not.toBe('glm');
      expect(seat.provider).not.toBe('kimi');
      expect(seat.provider).not.toBe('deepseek');
      expect(seat.forceModel ?? '').not.toMatch(/glm|kimi|deepseek/i);
    }
  });

  it('final judge is kimi — and kimi is filtered out of every other chain', () => {
    expect(routingSrc).toMatch(/final_judge:\s*\{\s*provider:\s*"kimi"/);
    // the diet-regime chain filter: kimi skipped for any task != final_judge
    expect(routingSrc).toMatch(/p === 'kimi' && normalizeTask\(request\.task\) !== 'final_judge'\) continue/);
  });

  it('no fallback chain contains deepseek', () => {
    const block = routingSrc.match(/CROSS_FAMILY_FALLBACK[^=]*= \{([\s\S]*?)\n\};/)?.[1] ?? '';
    expect(block.length).toBeGreaterThan(0);
    const chainEntries = block.split('\n').filter(l => /^\s*\w+:\s*\[/.test(l));
    for (const line of chainEntries) {
      const rhs = line.slice(line.indexOf('['));
      expect(rhs).not.toMatch(/"deepseek"/);
    }
  });

  it('glm price table entry exists (central meter can bill the producer)', () => {
    expect(routingSrc).toMatch(/"glm-5\.3":\s*\{[\s\S]*?costPer1kInput:\s*0\.0014/);
  });

  it('glm rate gate is wired at the provider call site', () => {
    expect(routingSrc).toMatch(/glmRateGate/);
    expect(routingSrc).toMatch(/GLM_MAX_CONCURRENT/);
    expect(routingSrc).toMatch(/GLM_MIN_SPACING_MS/);
  });
});
