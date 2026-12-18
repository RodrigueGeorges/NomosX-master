/**
 * Verifier startup probes (A2b) — an ENABLED verifier (reranker, NLI,
 * MiniCheck) that does not answer its startup check must hard-stop the run
 * as capability_insufficient. Never a silent degradation: a chain that
 * reports NLI/reranker verdicts it never computed is worse than no chain.
 */
import { probeVerifierCapabilities } from '../../../lib/agent/capability-matrix';

const okFetch = (body: unknown = { ready: true }) => (async () => ({
  ok: true,
  status: 200,
  json: async () => body,
})) as unknown as typeof fetch;

const deadFetch = (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;

describe('probeVerifierCapabilities', () => {
  it('passes when all enabled verifiers answer', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      env: { NOMOSX_MINICHECK: '0' } as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(true);
    expect(v.reason).toBeUndefined();
  });

  it('fails closed when the reranker service is unreachable', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: deadFetch,
      nliProbe: async () => ({ source: 'local-nli' }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/capability_insufficient/);
    expect(v.reason).toMatch(/reranker/);
  });

  it('fails closed when the reranker reports not-ready', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch({ ready: false, error: 'model load failed' }),
      nliProbe: async () => ({ source: 'local-nli' }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/reranker/);
  });

  it('fails closed when NLI can only serve the embedding fallback — that fallback IS the forbidden degradation', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'embedding-fallback' }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/nli/i);
  });

  it('fails closed when MiniCheck is ENABLED but the service returns nothing', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      minicheckProbe: async () => false,
      env: { NOMOSX_MINICHECK: '1' } as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/minicheck/);
  });

  it('does not probe MiniCheck when disabled — an off verifier cannot block the run', async () => {
    let probed = false;
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      minicheckProbe: async () => { probed = true; return false; },
      env: { NOMOSX_MINICHECK: '0' } as NodeJS.ProcessEnv,
    });
    expect(probed).toBe(false);
    expect(v.ok).toBe(true);
    const mc = v.probes.find(p => p.verifier === 'minicheck');
    expect(mc?.enabled).toBe(false);
  });

  it('an NLI probe that throws is a failure, not a pass', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => { throw new Error('model load OOM'); },
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/nli/i);
  });
});
