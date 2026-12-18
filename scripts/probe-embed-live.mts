const { probeVerifierCapabilities } = await import('../lib/agent/capability-matrix');
const v = await probeVerifierCapabilities({
  fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ ready: true }) })) as any,
  nliProbe: async () => ({ source: 'local-nli' }),
  // embeddingProbe NOT injected — the real one runs against the configured provider
});
const ep = v.probes.find((p: any) => p.verifier === 'embeddings');
console.log('embeddings probe:', JSON.stringify(ep));
