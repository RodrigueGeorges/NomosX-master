/**
 * Central cost meter — the audit of 2026-12-18 found manual addCost discipline
 * covered 66/197 call sites, missing the heaviest (reader, compressor, analyst
 * multipass): displayed cost was ~7% of real spend ($0.73 shown vs $10 real).
 * These tests pin the structural fix: metering inside the LLM layer itself.
 */
import {
  beginCostScope,
  endCostScope,
  getCostScope,
  recordMeteredSpend,
} from '../../../lib/llm/unified-llm';

const entry = (over: Partial<Parameters<typeof recordMeteredSpend>[0]> = {}) => ({
  provider: 'deepseek',
  model: 'deepseek-flash',
  costUsd: 0.01,
  tokensInput: 50000,
  tokensOutput: 2000,
  at: Date.now(),
  stream: false,
  burned: false,
  ...over,
});

describe('central cost meter', () => {
  it('accumulates spend within an active scope', () => {
    beginCostScope('t-accum');
    recordMeteredSpend(entry());
    recordMeteredSpend(entry({ costUsd: 0.02 }));
    const s = getCostScope('t-accum');
    expect(s.totalUsd).toBeCloseTo(0.03, 6);
    expect(s.calls).toBe(2);
    expect(s.tokensInput).toBe(100000);
    endCostScope('t-accum');
  });

  it('ignores spend recorded with no active scope (worker idle noise stays out)', () => {
    recordMeteredSpend(entry({ costUsd: 5 }));
    expect(getCostScope('t-never-begun').totalUsd).toBe(0);
  });

  it('stops recording after endCostScope', () => {
    beginCostScope('t-ended');
    endCostScope('t-ended');
    recordMeteredSpend(entry({ costUsd: 1 }));
    expect(getCostScope('t-ended').totalUsd).toBe(0);
  });

  it('tracks burned spend separately — empty-content reasoning calls are real money', () => {
    beginCostScope('t-burn');
    recordMeteredSpend(entry({ burned: true, costUsd: 0.005 }));
    recordMeteredSpend(entry({ costUsd: 0.01 }));
    const s = getCostScope('t-burn');
    expect(s.totalUsd).toBeCloseTo(0.015, 6);
    expect(s.burnedUsd).toBeCloseTo(0.005, 6);
    endCostScope('t-burn');
  });

  it('breaks down cost per provider for the run report', () => {
    beginCostScope('t-providers');
    recordMeteredSpend(entry({ provider: 'deepseek', costUsd: 0.01 }));
    recordMeteredSpend(entry({ provider: 'kimi', model: 'kimi-k3.1-pro', costUsd: 0.03 }));
    const s = getCostScope('t-providers');
    expect(s.byProvider.deepseek).toBeCloseTo(0.01, 6);
    expect(s.byProvider.kimi).toBeCloseTo(0.03, 6);
    endCostScope('t-providers');
  });

  it('records zero-cost calls as nothing (freepool noise does not inflate)', () => {
    beginCostScope('t-zero');
    recordMeteredSpend(entry({ costUsd: 0 }));
    expect(getCostScope('t-zero').calls).toBe(0);
    endCostScope('t-zero');
  });

  it('one call feeds all overlapping scopes (worker running two pipelines)', () => {
    beginCostScope('t-overlap-1');
    beginCostScope('t-overlap-2');
    recordMeteredSpend(entry({ costUsd: 0.01 }));
    expect(getCostScope('t-overlap-1').totalUsd).toBeCloseTo(0.01, 6);
    expect(getCostScope('t-overlap-2').totalUsd).toBeCloseTo(0.01, 6);
    endCostScope('t-overlap-1');
    endCostScope('t-overlap-2');
  });
});

describe('hard cost cap (fail-closed)', () => {
  it('refuses calls once the cap is reached', async () => {
    const { beginCostScope: begin, endCostScope: end, recordMeteredSpend: rec, assertCostScopesWithinCap } = await import('../../../lib/llm/unified-llm');
    begin('t-cap', { capUsd: 0.02 });
    rec({ provider: 'deepseek', model: 'deepseek-flash', costUsd: 0.025, tokensInput: 1, tokensOutput: 1, at: Date.now(), stream: false, burned: false });
    expect(() => assertCostScopesWithinCap()).toThrow(/cost_cap_exceeded/);
    end('t-cap');
  });

  it('passes while under cap', async () => {
    const { beginCostScope: begin, endCostScope: end, recordMeteredSpend: rec, assertCostScopesWithinCap } = await import('../../../lib/llm/unified-llm');
    begin('t-under', { capUsd: 5 });
    rec({ provider: 'glm', model: 'glm-5.3-flash', costUsd: 0.01, tokensInput: 1, tokensOutput: 1, at: Date.now(), stream: false, burned: false });
    expect(() => assertCostScopesWithinCap()).not.toThrow();
    end('t-under');
  });

  it('uncapped scopes never refuse', async () => {
    const { beginCostScope: begin, endCostScope: end, recordMeteredSpend: rec, assertCostScopesWithinCap } = await import('../../../lib/llm/unified-llm');
    begin('t-uncapped');
    rec({ provider: 'deepseek', model: 'deepseek-flash', costUsd: 999, tokensInput: 1, tokensOutput: 1, at: Date.now(), stream: false, burned: false });
    expect(() => assertCostScopesWithinCap()).not.toThrow();
    end('t-uncapped');
  });
});
