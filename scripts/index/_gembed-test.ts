// Empirical validation of the google backend: dims, latency, throughput, quota behaviour.
import { embedBatchDetailed, embedTextDetailed, cosineSimilarity } from '../../lib/agent/semantic-engine';
async function main() {
  process.env.EMBEDDING_BACKEND = 'google';
  // force re-import behaviour: embeddingBackendOrder reads env at call time — fine.
  const a = await embedTextDetailed('The central bank raised interest rates to fight inflation.', 'search_document');
  const b = await embedTextDetailed('monetary tightening against rising prices', 'search_query');
  const c = await embedTextDetailed('The football team won the championship final.', 'search_document');
  console.log(`single: model=${a.model} dims=${a.embedding.length} related=${cosineSimilarity(a.embedding, b.embedding).toFixed(3)} unrelated=${cosineSimilarity(b.embedding, c.embedding).toFixed(3)}`);
  // batch throughput: 3 batches of 100 synthetic docs
  const docs = Array.from({ length: 100 }, (_, i) => `Document ${i}: economic policy analysis of inflation targeting, central banking, and fiscal consolidation in advanced economies.`);
  const t = Date.now();
  let ok = 0, failed = 0;
  for (let wave = 0; wave < 3; wave++) {
    const r = await embedBatchDetailed(docs, 'search_document');
    if (r.model === 'gemini-embedding-001' && r.embeddings.every(e => e.length === 1536 && e.some(x => x !== 0))) ok += r.embeddings.length; else failed += docs.length;
    console.log(`wave ${wave}: model=${r.model} elapsed=${((Date.now() - t) / 1000).toFixed(1)}s`);
  }
  console.log(`throughput: ${ok + failed} docs in ${((Date.now() - t) / 1000).toFixed(1)}s = ${((ok + failed) / ((Date.now() - t) / 1000)).toFixed(0)} docs/s, ok=${ok} failed=${failed}`);
  process.exit(0);
}
main().catch(e => { console.error('ERR', e.message?.slice(0, 200)); process.exit(1); });
