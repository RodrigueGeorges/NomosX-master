/* eslint-disable no-console */
/**
 * Re-embed the source store with the active embedding backend.
 *
 * Searches only compare vectors from the same model (Source.embeddingModel),
 * so switching backend (e.g. EMBEDDING_BACKEND=local → EmbeddingGemma-300M)
 * leaves older OpenAI/Cohere vectors invisible to retrieval until they are
 * re-embedded. This loops backfillEmbeddings until nothing is left.
 *
 *   EMBEDDING_BACKEND=local node --env-file=.env.local --import tsx scripts/reembed-sources.ts [--max 20000] [--check]
 *
 * --check embeds two sentences, prints the model and a similarity sanity
 * check, then exits (use it first: it downloads the model once, ~300 MB q8).
 */
import { backfillEmbeddings, embedTextDetailed, cosineSimilarity, activeEmbeddingModel, getEmbeddingHealth } from '../lib/agent/semantic-engine';

async function main() {
  const maxIdx = process.argv.indexOf('--max');
  const max = maxIdx > 0 ? Number(process.argv[maxIdx + 1]) : 20000;
  console.log(`[reembed] active model: ${activeEmbeddingModel()}`);

  if (process.argv.includes('--check')) {
    const a = await embedTextDetailed('The central bank raised interest rates to fight inflation.', 'search_document');
    const b = await embedTextDetailed('monetary tightening against rising prices', 'search_query');
    const c = await embedTextDetailed('The football team won the championship final.', 'search_document');
    console.log(`[reembed] model=${a.model} dims=${a.embedding.length}`);
    console.log(`[reembed] related pair ${cosineSimilarity(a.embedding, b.embedding).toFixed(3)} > unrelated ${cosineSimilarity(b.embedding, c.embedding).toFixed(3)} ?`);
    console.log('[reembed] health', getEmbeddingHealth());
    return;
  }

  let done = 0;
  for (;;) {
    const { embedded, remaining } = await backfillEmbeddings(200);
    done += embedded;
    console.log(`[reembed] +${embedded} (total ${done}), remaining ${remaining}`);
    if (embedded === 0 || remaining === 0 || done >= max) break;
  }
  console.log('[reembed] health', getEmbeddingHealth());
}

main().then(() => process.exit(0)).catch(err => { console.error(err); process.exit(1); });
