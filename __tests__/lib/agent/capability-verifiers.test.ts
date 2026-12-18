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

const passEmbed = async () => ({ ok: true, model: 'test-embed', simClose: 0.5, simFar: 0.1 });

describe('probeVerifierCapabilities', () => {
  it('passes when all enabled verifiers answer', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: passEmbed,
      env: { NOMOSX_MINICHECK: '0' } as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(true);
    expect(v.reason).toBeUndefined();
  });

  it('fails closed when the reranker service is unreachable', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: deadFetch,
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: passEmbed,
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
      embeddingProbe: passEmbed,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/reranker/);
  });

  it('fails closed when NLI can only serve the embedding fallback — that fallback IS the forbidden degradation', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'embedding-fallback' }),
      embeddingProbe: passEmbed,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/nli/i);
  });

  it('fails closed when MiniCheck is ENABLED but the service returns nothing', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: passEmbed,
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
      embeddingProbe: passEmbed,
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
      embeddingProbe: passEmbed,
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/nli/i);
  });
  it('fails closed when embeddings cannot separate a close pair from an unrelated one', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: async () => ({ ok: false, model: 'nemotron-3.5-embed-1b', simClose: 0.02, simFar: 0.01 }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/capability_insufficient/);
    expect(v.reason).toMatch(/embeddings/);
  });

  it('fails closed when no embedding provider answers at all (model none)', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: async () => ({ ok: false, model: 'none' }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/embeddings/);
  });

  it('an embedding probe that throws is a failure, not a pass', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: async () => { throw new Error('NIM unreachable'); },
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(false);
    expect(v.reason).toMatch(/embeddings/);
  });

  it('passes with a real separation signal on the configured provider', async () => {
    const v = await probeVerifierCapabilities({
      fetchImpl: okFetch(),
      nliProbe: async () => ({ source: 'local-nli' }),
      embeddingProbe: async () => ({ ok: true, model: 'nemotron-3.5-embed-1b', simClose: 0.62, simFar: 0.07 }),
      env: {} as NodeJS.ProcessEnv,
    });
    expect(v.ok).toBe(true);
    const ep = v.probes.find(p => p.verifier === 'embeddings');
    expect(ep?.ok).toBe(true);
    expect(ep?.detail).toContain('nemotron-3.5-embed-1b');
  });
});

