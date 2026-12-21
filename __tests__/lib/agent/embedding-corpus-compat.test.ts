/**
 * Permanent regression test — the August-November 2026 silent-corruption
 * class must never recur: vectors labeled with a model must be reproducible
 * by that model. Unit-level: the compat gate logic (cosine thresholding,
 * vector parsing) and the pin mechanics (no-failover ordering, pin error).
 * The live 10-doc probe itself runs in the v13 watcher and checklist — this
 * test locks the machinery.
 */
import { embeddingBackendOrder, cosineSimilarity } from '../../../lib/agent/semantic-engine';

describe('embedding provider pin (v13 directive 2026-12-20)', () => {
  const envBackup = { ...process.env };
  afterEach(() => {
    delete process.env.EMBEDDING_PROVIDER_PIN;
    process.env.EMBEDDING_BACKEND = envBackup.EMBEDDING_BACKEND;
  });

  it('pin restricts the backend order to exactly one backend', () => {
    process.env.EMBEDDING_PROVIDER_PIN = 'deepinfra';
    expect(embeddingBackendOrder()).toEqual(['deepinfra']);
  });

  it('pin nvidia excludes deepinfra and local — no failover chain', () => {
    process.env.EMBEDDING_PROVIDER_PIN = 'nvidia';
    expect(embeddingBackendOrder()).toEqual(['nvidia']);
  });

  it('nemotron chain never contains wrong-space backends', () => {
    delete process.env.EMBEDDING_PROVIDER_PIN;
    process.env.EMBEDDING_BACKEND = 'nemotron';
    const order = embeddingBackendOrder();
    expect(order).not.toContain('openai');
    expect(order).not.toContain('google');
    expect(order).not.toContain('cohere');
    expect(order).toContain('deepinfra');
    expect(order).toContain('nvidia');
  });

  it('cosine gate arithmetic: identical vectors = 1, orthogonal < threshold', () => {
    const a = [1, 0, 0], b = [1, 0, 0], c = [0, 1, 0];
    expect(cosineSimilarity(a, b)).toBeCloseTo(1, 5);
    expect(cosineSimilarity(a, c)).toBeCloseTo(0, 5);
    // the corruption signature: a vector orthogonal to its own re-embedding
    // must fail the 0.99 gate — locked
    expect(cosineSimilarity(a, c) >= 0.99).toBe(false);
  });
});

describe('pgvector retrieval filter (v13 post-mortem 2026-12-21)', () => {
  // Measured failure: the v13 run yielded nothing 283/283 times because the
  // SQL filtered embeddingModel = '<serving-backend-label>' while 42 415 v2
  // rows carry the historical 'nemotron-3.5-embed-1b' label — 99.5% of the
  // corpus excluded. In v2 mode the column is the space contract.
  it('v2 mode drops the embeddingModel equality filter', async () => {
    const { vectorStoreFilters } = await import('../../../lib/agent/semantic-engine');
    const f = vectorStoreFilters('embedding_v2', 'nemotron-3.5-embed-1b-deepinfra');
    expect(f.join(' ')).not.toContain('embeddingModel');
    expect(f.join(' ')).not.toContain('s.embedding IS NOT NULL');
  });

  it('legacy mode keeps the model-equality contract', async () => {
    const { vectorStoreFilters } = await import('../../../lib/agent/semantic-engine');
    const f = vectorStoreFilters('embedding', 'nemotron-3.5-embed-1b-deepinfra').join(' ');
    expect(f).toContain(`"embeddingModel" = 'nemotron-3.5-embed-1b-deepinfra'`);
  });
});
