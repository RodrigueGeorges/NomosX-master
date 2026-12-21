/**
 * NomosX Semantic Engine
 * 
 * Replaces keyword/n-gram matching with real vector embeddings.
 * Uses OpenAI text-embedding-3-small (1536 dims) for:
 * 
 * 1. Source embedding — embed title+abstract at ingestion time
 * 2. Query embedding — embed search queries for semantic retrieval
 * 3. Cosine similarity — rank sources by true semantic relevance
 * 4. Hybrid scoring — combine semantic + keyword + metadata signals
 * 5. Batch operations — embed multiple texts efficiently
 * 
 * Storage: Prisma Float[] field (Source.embeddings)
 * Future: pgvector native column for SQL-level similarity search
 */

import OpenAI from 'openai';
import { assertExecutionActive, getExecutionSignal } from '../worker/execution-scope';
import { embeddingsAllowed } from '../free-run';
import { prisma } from '../db';
import { getCachedLLMResponse, cacheLLMResponse } from '../cache/redis-cache';
import Sentry from '@sentry/nextjs';
import type { EnhancedQuery } from './query-enhancer';
import type { SourceForScoring, RelevanceScore } from './relevance-scorer';

// ============================================================================
// CONFIG
// ============================================================================

const EMBEDDING_MODEL = "text-embedding-3-small";
// Cohere embed-v4.0 also emits 1536 dims — a true drop-in fallback when the
// OpenAI account is down. Vectors from different models are NOT comparable,
// so every embedding is tagged via Source.embeddingModel and searches only
// compare vectors produced by the same backend.
const COHERE_EMBED_MODEL = "embed-v4.0";
const EMBEDDING_DIMS = 1536;
const BATCH_SIZE = 100; // OpenAI supports up to 2048 inputs per call
const MAX_INPUT_TOKENS = 8191; // Model limit per input
const MAX_CONCURRENT_BATCHES = 5; // Parallel API calls (5 × 100 = 500 texts in parallel)
const DB_UPDATE_CHUNK = 50; // DB transaction chunk size (avoid huge transactions)

let openaiClient: OpenAI | null = null;
let openaiEmbeddingDead = false; // flipped after first quota/auth failure — skip retries for the process lifetime
let openaiEmbedConsecutiveFailures = 0;
const OPENAI_EMBED_DEAD_AFTER_FAILURES = 3; // generic errors (429/5xx) also give up — Cohere fallback exists

function getClient(): OpenAI | null {
  const key = process.env.OPENAI_API_KEY;
  if (!key || key.startsWith('sk-place') || key.length < 20 || openaiEmbeddingDead) {
    return null;
  }
  if (!openaiClient) {
    openaiClient = new OpenAI({ apiKey: key });
  }
  return openaiClient;
}

function markOpenAIEmbeddingDead(err: any, succeeded = false): void {
  if (succeeded) { openaiEmbedConsecutiveFailures = 0; return; }
  const code = String(err?.code ?? err?.error?.code ?? "").toLowerCase();
  const msg = String(err?.message ?? err ?? "").toLowerCase();
  const accountError =
    err?.status === 401 ||
    code.includes("insufficient_quota") ||
    code.includes("credit_balance") ||
    msg.includes("no credits remaining") ||
    msg.includes("insufficient_quota") ||
    msg.includes("invalid api key");
  // Generic failures (429 rate-limit, 5xx, timeouts) don't prove the account
  // is dead — but three in a row mean the roundtrip is pure latency before
  // the Cohere fallback anyway, so stop paying it for the process lifetime.
  openaiEmbedConsecutiveFailures++;
  if (accountError || openaiEmbedConsecutiveFailures >= OPENAI_EMBED_DEAD_AFTER_FAILURES) {
    if (!openaiEmbeddingDead) {
      console.warn(`[SemanticEngine] OpenAI embeddings disabled for this process (${accountError ? 'account error' : `${openaiEmbedConsecutiveFailures} consecutive failures`}) — Cohere fallback active.`);
    }
    openaiEmbeddingDead = true;
  }
}

/**
 * Cohere embed-v4.0 fallback (COHERE_API_KEY). Returns 1536-dim vectors.
 * inputType: 'search_document' for stored sources, 'search_query' for queries.
 */
// Cohere account errors (401/402 payment required/403, quota 429) are not
// transient: the 2026-12-02 radar run retried a 402-dead Cohere on every
// call and silently degraded to zero vectors. Dead for the process lifetime.
let cohereEmbeddingDead = false;

// Embedding health — degradation must be visible in run stats, not only in
// logs. Read by persistence-tail into stats.embeddingHealth.
const embeddingHealth = { zeroVectors: 0, calls: 0, lastError: '' as string };

export function getEmbeddingHealth() {
  return {
    ...embeddingHealth,
    openaiDead: openaiEmbeddingDead,
    cohereDead: cohereEmbeddingDead,
    degraded: embeddingHealth.zeroVectors > 0,
  };
}

/** Test hook. */
export function resetEmbeddingHealth(): void {
  embeddingHealth.zeroVectors = 0; embeddingHealth.calls = 0; embeddingHealth.lastError = '';
  cohereEmbeddingDead = false;
  googleEmbeddingDead = false;
  nvidiaEmbeddingDead = false;
}

function noteZeroVectors(n: number, reason: string): void {
  embeddingHealth.zeroVectors += n;
  if (reason) embeddingHealth.lastError = reason.slice(0, 160);
}

async function cohereEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  const key = process.env.COHERE_API_KEY;
  if (!key || key.length < 10 || cohereEmbeddingDead) return null;
  assertExecutionActive();
  const parent = getExecutionSignal();

  // Cohere /v2/embed caps at 96 texts per request — BATCH_SIZE (100) is
  // tuned for OpenAI's 2048 limit, so fallback batches must be sub-chunked
  // here or every Cohere call dies with HTTP 400 (observed live: batch at
  // offset 100 rejected with "total number of texts must be at most 96").
  const COHERE_MAX_TEXTS = 96;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += COHERE_MAX_TEXTS) {
    const chunk = texts.slice(i, i + COHERE_MAX_TEXTS);
    const timeout = AbortSignal.timeout(30000);
    const res = await fetch("https://api.cohere.com/v2/embed", {
      method: "POST",
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: COHERE_EMBED_MODEL,
        input_type: inputType,
        embedding_types: ["float"],
        texts: chunk,
      }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 120);
      if ([401, 402, 403].includes(res.status) || (res.status === 429 && /quota|limit|billing|trial/i.test(body))) {
        if (!cohereEmbeddingDead) console.warn(`[SemanticEngine] Cohere embeddings disabled for this process (HTTP ${res.status} — account error).`);
        cohereEmbeddingDead = true;
      }
      throw new Error(`Cohere embed HTTP ${res.status}: ${body}`);
    }
    const j = await res.json();
    const vecs = j?.embeddings?.float;
    if (!Array.isArray(vecs) || vecs.length !== chunk.length) return null;
    out.push(...vecs);
  }
  return out;
}

// ── NVIDIA NIM embedding backend ───────────────────────────────────────────
// nemotron-3.5-embed-1b hosted on integrate.api.nvidia.com: measured 133
// docs/s single-batch on the free dev tier (2026-12-06) where the Gemini
// free tier stalls at ~0 sustained docs/min. Native 2048 dims truncated to
// EMBEDDING_DIMS — measured separation unchanged (related 0.375→0.381,
// unrelated <0.08): the trailing coordinates carry no ranking signal for
// this use. Cross-lingual validated: a French query matches the English
// paraphrase at the same score as the French document.
export const NVIDIA_EMBED_MODEL = process.env.NVIDIA_EMBED_MODEL_NAME || 'nemotron-3.5-embed-1b';
// the NIM api routes on the fully-qualified publisher/model id
const NVIDIA_EMBED_API_ID = process.env.NVIDIA_EMBED_MODEL_ID || 'nvidia/nemotron-3.5-embed-1b';
const NVIDIA_BATCH_MAX = 50;
let nvidiaEmbeddingDead = false;

/** embedding_v2 switch (directive 2026-12-20): after mass re-embedding and
 *  validation, EMBEDDING_STORE_COLUMN=embedding_v2 flips retrieval AND writes
 *  to the validated nemotron-space column. Legacy stays frozen history until
 *  Rodrigue orders the drop post-v13. Default: legacy behaviour, untouched. */
export function embeddingStoreColumn(): 'embedding' | 'embedding_v2' {
  return process.env.EMBEDDING_STORE_COLUMN === 'embedding_v2' ? 'embedding_v2' : 'embedding';
}

async function nvidiaEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  const key = process.env.NVIDIA_API_KEY;
  if (!key || key.length < 10 || nvidiaEmbeddingDead) return null;
  assertExecutionActive();
  const parent = getExecutionSignal();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += NVIDIA_BATCH_MAX) {
    const chunk = texts.slice(i, i + NVIDIA_BATCH_MAX);
    const timeout = AbortSignal.timeout(60000);
    const res = await fetch('https://integrate.api.nvidia.com/v1/embeddings', {
      method: 'POST',
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: NVIDIA_EMBED_API_ID,
        input: chunk.map(t => t.slice(0, 8000)),
        input_type: inputType === 'search_query' ? 'query' : 'passage',
        encoding_format: 'float',
      }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      if ([401, 403].includes(res.status)) {
        if (!nvidiaEmbeddingDead) console.warn(`[SemanticEngine] NVIDIA embeddings disabled for this process (HTTP ${res.status} — auth error).`);
        nvidiaEmbeddingDead = true;
      }
      throw new Error(`NVIDIA embed HTTP ${res.status}: ${body}`);
    }
    const j = await res.json();
    const vecs: number[][] = (j?.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d?.embedding);
    if (!Array.isArray(vecs) || vecs.length !== chunk.length || vecs.some(v => !Array.isArray(v))) return null;
    out.push(...vecs.map(v => v.length >= EMBEDDING_DIMS ? v.slice(0, EMBEDDING_DIMS) : padToDims(v)));
  }
  return out;
}

// ── DeepInfra embedding backend (2026-12-20) ─────────────────────────────
// Hosts nvidia/Nemotron-3.5-Embed-1B-BF16 — the EXACT corpus model — at
// $0.015/1M tokens (cents per run). This is the NIM-outage backstop: same
// vector space, zero local RAM on a 7.6GB machine where the local model is
// measured non-viable (0.2-0.9GB free post-load). Native 2048 dims truncated
// to EMBEDDING_DIMS exactly like the NIM path; L2-normalization differences
// are invisible to cosine retrieval.
const DEEPINFRA_EMBED_API_ID = process.env.DEEPINFRA_EMBED_MODEL_ID || 'nvidia/Nemotron-3.5-Embed-1B-BF16';
let deepinfraEmbeddingDead = false;

async function deepinfraEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  const key = process.env.DEEPINFRA_API_KEY || process.env.DEEPINFRA_TOKEN;
  if (!key || key.length < 10 || deepinfraEmbeddingDead) return null;
  assertExecutionActive();
  const parent = getExecutionSignal();
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += NVIDIA_BATCH_MAX) {
    const chunk = texts.slice(i, i + NVIDIA_BATCH_MAX);
    const timeout = AbortSignal.timeout(60000);
    const res = await fetch('https://api.deepinfra.com/v1/openai/embeddings', {
      method: 'POST',
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: DEEPINFRA_EMBED_API_ID,
        input: chunk.map(t => t.slice(0, 8000)),
        input_type: inputType === 'search_query' ? 'query' : 'passage',
        encoding_format: 'float',
      }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      if ([401, 402, 403].includes(res.status)) {
        if (!deepinfraEmbeddingDead) console.warn(`[SemanticEngine] DeepInfra embeddings disabled for this process (HTTP ${res.status} — auth/billing).`);
        deepinfraEmbeddingDead = true;
      }
      throw new Error(`DeepInfra embed HTTP ${res.status}: ${body}`);
    }
    const j = await res.json();
    const vecs: number[][] = (j?.data ?? []).sort((a: any, b: any) => a.index - b.index).map((d: any) => d?.embedding);
    if (!Array.isArray(vecs) || vecs.length !== chunk.length || vecs.some(v => !Array.isArray(v))) return null;
    out.push(...vecs.map(v => v.length >= EMBEDDING_DIMS ? v.slice(0, EMBEDDING_DIMS) : padToDims(v)));
  }
  return out;
}

// ── Google Gemini embedding backend ────────────────────────────────────────
// gemini-embedding-001: #1 on MTEB multilingual at release — important for
// the French/EU corpus — and natively emits up to 3072 dims with a
// configurable output dimensionality, so we request EMBEDDING_DIMS directly:
// no zero-padding hack, vectors are true 1536-dim. batchEmbedContents accepts
// up to 100 texts per HTTP request. Free tier exists on most API keys; quota
// exhaustion (429) is retried with backoff by the caller loop, while auth
// failures (401/403) disable the backend for the process lifetime.
export const GOOGLE_EMBED_MODEL = process.env.GOOGLE_EMBED_MODEL_NAME || 'gemini-embedding-001';
const GOOGLE_BATCH_MAX = 100;
let googleEmbeddingDead = false;

async function googleEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  const key = process.env.GOOGLE_API_KEY;
  if (!key || key.length < 10 || googleEmbeddingDead) return null;
  assertExecutionActive();
  const parent = getExecutionSignal();
  const taskType = inputType === 'search_query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT';
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += GOOGLE_BATCH_MAX) {
    const chunk = texts.slice(i, i + GOOGLE_BATCH_MAX);
    const timeout = AbortSignal.timeout(60000);
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GOOGLE_EMBED_MODEL}:batchEmbedContents?key=${key}`, {
      method: 'POST',
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requests: chunk.map(t => ({
          model: `models/${GOOGLE_EMBED_MODEL}`,
          content: { parts: [{ text: t.slice(0, 8000) }] },
          taskType,
          outputDimensionality: EMBEDDING_DIMS,
        })),
      }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 200);
      if ([401, 403].includes(res.status)) {
        if (!googleEmbeddingDead) console.warn(`[SemanticEngine] Google embeddings disabled for this process (HTTP ${res.status} — auth error).`);
        googleEmbeddingDead = true;
      }
      throw new Error(`Google embed HTTP ${res.status}: ${body}`);
    }
    const j = await res.json();
    const vecs: number[][] = (j?.embeddings ?? []).map((e: any) => e?.values);
    if (!Array.isArray(vecs) || vecs.length !== chunk.length || vecs.some(v => !Array.isArray(v))) return null;
    out.push(...vecs);
  }
  return out;
}

// ── Local open-weights backend ─────────────────────────────────────────────
// EmbeddingGemma-300M (Google, open weights): #1 on MTEB multilingual /
// English / code under 500M parameters, 768-dim with Matryoshka truncation,
// ONNX via @huggingface/transformers (already a dependency for the local NLI
// model). Runs on the worker CPU: no API key, no bill, no outage. Vectors are
// zero-padded to EMBEDDING_DIMS (cosine and dot products are unchanged by
// zero padding) so they fit the vector(1536) column, and tagged with their
// own embeddingModel — searches only ever compare same-model vectors.
export const LOCAL_EMBED_MODEL = process.env.LOCAL_EMBED_MODEL_NAME || 'embeddinggemma-300m';
const LOCAL_EMBED_ID = process.env.LOCAL_EMBED_MODEL_ID || 'onnx-community/embeddinggemma-300m-ONNX';
const LOCAL_EMBED_DTYPE = process.env.LOCAL_EMBED_DTYPE || 'q8';
const LOCAL_BATCH = 16;
let localEmbeddingDead = false;
let localModelPromise: Promise<{ tokenizer: any; model: any } | null> | null = null;

function loadLocalModel(): Promise<{ tokenizer: any; model: any } | null> {
  if (!localModelPromise) {
    localModelPromise = (async () => {
      try {
        const tf: any = await import('@huggingface/transformers');
        const tokenizer = await tf.AutoTokenizer.from_pretrained(LOCAL_EMBED_ID);
        const model = await tf.AutoModel.from_pretrained(LOCAL_EMBED_ID, { dtype: LOCAL_EMBED_DTYPE });
        return { tokenizer, model };
      } catch (err) {
        localEmbeddingDead = true;
        embeddingHealth.lastError = `local model load failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 160);
        console.warn(`[SemanticEngine] Local embedding model unavailable (${LOCAL_EMBED_ID}): ${embeddingHealth.lastError}`);
        return null;
      }
    })();
  }
  return localModelPromise;
}

/** EmbeddingGemma task prefixes (model card): asymmetric query/document. */
export function localPrefix(text: string, inputType: "search_document" | "search_query"): string {
  return inputType === "search_query" ? `task: search result | query: ${text}` : `title: none | text: ${text}`;
}

export function padToDims(v: number[]): number[] {
  if (v.length >= EMBEDDING_DIMS) return v.slice(0, EMBEDDING_DIMS);
  return v.concat(new Array(EMBEDDING_DIMS - v.length).fill(0));
}

async function localEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  if (localEmbeddingDead) return null;
  const loaded = await loadLocalModel();
  if (!loaded) return null;
  const out: number[][] = [];
  for (let i = 0; i < texts.length; i += LOCAL_BATCH) {
    assertExecutionActive();
    const chunk = texts.slice(i, i + LOCAL_BATCH).map(t => localPrefix(t.slice(0, 8000), inputType));
    const inputs = await loaded.tokenizer(chunk, { padding: true, truncation: true, max_length: 2048 });
    const res = await loaded.model(inputs);
    const vecs: number[][] = res?.sentence_embedding?.tolist?.() ?? [];
    if (vecs.length !== chunk.length) return null;
    out.push(...vecs.map(padToDims));
  }
  return out;
}

type EmbedBackend = 'nemotronlocal' | 'openai' | 'google' | 'nvidia' | 'deepinfra' | 'cohere' | 'local';

/** EMBEDDING_BACKEND=local|openai|google|cohere|auto (default auto: OpenAI →
 *  Google → Cohere → local). "local" pins EmbeddingGemma as the single
 *  backend; "google" pins gemini-embedding-001 — the recommended setting
 *  when no paid embedding account is funded but a Google key exists: one
 *  model for the whole store, native 1536 dims, no mixed spaces. */
/** v13 pin (directive 2026-12-20): when set, ONLY the pinned backend may
 *  serve — no mid-run failover. A dead pinned backend is capability_insufficient,
 *  never silent wrong-space or cross-provider degradation. */
export function embeddingProviderPin(): EmbedBackend | null {
  const p = (process.env.EMBEDDING_PROVIDER_PIN || '').toLowerCase().trim();
  return p ? (p as EmbedBackend) : null;
}

export function embeddingBackendOrder(): EmbedBackend[] {
  const pin = embeddingProviderPin();
  if (pin) return [pin];
  switch ((process.env.EMBEDDING_BACKEND || 'auto').toLowerCase()) {
    case 'local': return ['local'];
    case 'google': return ['google']; // pinned: once the store is gemini-embedded, a fallback vector only matches the wrong space — explicit degradation beats silent wrong-space recall
    case 'nvidia': return ['nvidia']; // pinned for the same reason
    // nemotron (2026-12-20): same-space-only chain for the NIM-outage regime —
    // local service first (free, no rate limit), NIM as the RAM-saving
    // alternative. Wrong-space backends stay unreachable BY DESIGN: a dead
    // chain must fail the startup probe, never silently degrade recall.
    case 'nemotron': return ['nvidia', 'deepinfra', 'nemotronlocal'];
    case 'cohere': return ['nemotronlocal', 'nvidia', 'cohere', 'google', 'local'];
    case 'openai': return ['nemotronlocal', 'nvidia', 'openai', 'google', 'cohere', 'local'];
    // nemotronlocal first (2026-12-13): 99.9% of the corpus is embedded with
    // nemotron-3.5-embed-1b — query vectors MUST live in the same space, and
    // the local service (:8090) is free, rate-limit-less and bit-compatible
    // with NIM output. openai/google/cohere produce wrong-space vectors for
    // this corpus; they remain only as last-resort degradation.
    default: return ['nemotronlocal', 'nvidia', 'openai', 'google', 'cohere', 'local'];
  }
}

const MODEL_OF: Record<EmbedBackend, string> = { nemotronlocal: 'nemotron-3.5-embed-1b', openai: EMBEDDING_MODEL, google: GOOGLE_EMBED_MODEL, nvidia: NVIDIA_EMBED_MODEL, deepinfra: 'nemotron-3.5-embed-1b-deepinfra', cohere: COHERE_EMBED_MODEL, local: LOCAL_EMBED_MODEL };

/** The model new vectors would be produced with right now. */
export function activeEmbeddingModel(): string {
  for (const b of embeddingBackendOrder()) {
    if (b === 'openai' && getClient()) return MODEL_OF.openai;
    if (b === 'google' && (process.env.GOOGLE_API_KEY ?? '').length >= 10 && !googleEmbeddingDead) return MODEL_OF.google;
    if (b === 'nvidia' && (process.env.NVIDIA_API_KEY ?? '').length >= 10 && !nvidiaEmbeddingDead) return MODEL_OF.nvidia;
    if (b === 'deepinfra' && ((process.env.DEEPINFRA_API_KEY ?? process.env.DEEPINFRA_TOKEN ?? '').length >= 10) && !deepinfraEmbeddingDead) return MODEL_OF.deepinfra;
    if (b === 'cohere' && (process.env.COHERE_API_KEY ?? '').length >= 10 && !cohereEmbeddingDead) return MODEL_OF.cohere;
    if (b === 'local' && !localEmbeddingDead) return MODEL_OF.local;
  }
  return 'none';
}

// Local nemotron service (:8090) — same model as 99.9% of the corpus
// embeddings, bit-compatible with NIM (truncate-1536 + renorm). Free and
// unrate-limited; dead-state flips after consecutive failures like the others.
let nemotronLocalDead = false;
async function nemotronLocalEmbed(texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  if (nemotronLocalDead) return null;
  try {
    const base = (process.env.NOMOSX_EMBED_URL || process.env.EMBED_SERVICE_URL || 'http://127.0.0.1:8090').replace(/\/$/, '');
    const res = await fetch(`${base}/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texts, input_type: inputType }),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`nemotron-local HTTP ${res.status}`);
    const j = await res.json() as { embeddings?: number[][] };
    if (!Array.isArray(j.embeddings) || j.embeddings.length !== texts.length) throw new Error('nemotron-local bad shape');
    return j.embeddings;
  } catch (e) {
    nemotronLocalDead = true;
    console.warn('[SemanticEngine] nemotron-local unavailable — falling back (', String(e).slice(0, 80), ')');
    return null;
  }
}

async function embedWith(backend: EmbedBackend, texts: string[], inputType: "search_document" | "search_query"): Promise<number[][] | null> {
  if (backend === 'nemotronlocal') {
    return nemotronLocalEmbed(texts, inputType);
  }
  if (backend === 'openai') {
    const client = getClient();
    if (!client) return null;
    try {
      assertExecutionActive();
      const response = await client.embeddings.create({
        model: EMBEDDING_MODEL,
        input: texts,
        dimensions: EMBEDDING_DIMS,
      }, { signal: getExecutionSignal(), timeout: 30000, maxRetries: 0 });
      markOpenAIEmbeddingDead(null, true);
      return response.data.sort((a, b) => a.index - b.index).map(d => d.embedding);
    } catch (err) {
      markOpenAIEmbeddingDead(err);
      return null;
    }
  }
  if (backend === 'cohere') {
    try {
      const v = await cohereEmbed(texts, inputType);
      return v && v.length === texts.length ? v : null;
    } catch (err) {
      embeddingHealth.lastError = String(err instanceof Error ? err.message : err).slice(0, 160);
      return null;
    }
  }
  if (backend === 'deepinfra') {
    try {
      const v = await deepinfraEmbed(texts, inputType);
      return v && v.length === texts.length ? v : null;
    } catch (err) {
      embeddingHealth.lastError = String(err instanceof Error ? err.message : err).slice(0, 160);
      return null;
    }
  }
  if (backend === 'google') {
    try {
      const v = await googleEmbed(texts, inputType);
      return v && v.length === texts.length ? v : null;
    } catch (err) {
      embeddingHealth.lastError = String(err instanceof Error ? err.message : err).slice(0, 160);
      return null;
    }
  }
  if (backend === 'nvidia') {
    try {
      const v = await nvidiaEmbed(texts, inputType);
      return v && v.length === texts.length ? v : null;
    } catch (err) {
      embeddingHealth.lastError = String(err instanceof Error ? err.message : err).slice(0, 160);
      return null;
    }
  }
  try {
    return await localEmbed(texts, inputType);
  } catch (err) {
    embeddingHealth.lastError = `local embed failed: ${String(err instanceof Error ? err.message : err)}`.slice(0, 160);
    return null;
  }
}

function zeroVector(): number[] {
  return new Array(EMBEDDING_DIMS).fill(0);
}

/**
 * True when an embedding is the failure sentinel (all zeros) rather than a
 * real vector. embedText/embedBatch return zero vectors on backend failure —
 * including an aborted execution scope — and callers that persist embeddings
 * MUST refuse these (run-11: 279 null vectors written to ConceptNode while
 * the scope was closed and the Cohere fallback was refused).
 */
export function isZeroEmbedding(v: number[] | null | undefined): boolean {
  return !v || v.length === 0 || v.every(x => x === 0);
}

// ============================================================================
// CORE: EMBED TEXT
// ============================================================================

/**
 * Embed a single text string. Returns 1536-dim float array.
 * Falls back to Cohere embed-v4.0 when OpenAI is unavailable.
 */
export async function embedText(text: string): Promise<number[]> {
  return (await embedTextDetailed(text)).embedding;
}

/**
 * Detailed variant — also reports which backend produced the vector so
 * callers can tag Source.embeddingModel and keep comparisons model-consistent.
 */
export async function embedTextDetailed(
  text: string,
  inputType: "search_document" | "search_query" = "search_document",
): Promise<{ embedding: number[]; model: string }> {
  if (!text || text.trim().length === 0) {
    return { embedding: new Array(EMBEDDING_DIMS).fill(0), model: "none" };
  }
  if (!embeddingsAllowed()) return { embedding: zeroVector(), model: "none" };

  // Truncate to ~30k chars (~8k tokens) to stay within model limits
  const truncated = text.slice(0, 30000);

  for (const backend of embeddingBackendOrder()) {
    const v = await embedWith(backend, [truncated], inputType);
    if (v?.[0]?.length === EMBEDDING_DIMS) return { embedding: v[0], model: MODEL_OF[backend] };
  }

  if (embeddingProviderPin()) {
    throw new Error(`capability_insufficient: pinned embedding provider '${embeddingProviderPin()}' failed — mid-run failover forbidden (v13 directive)`);
  }
  if (embeddingHealth.zeroVectors === 0) {
    console.warn('[SemanticEngine] No embedding backend available — returning zero vector. Semantic search will be degraded (counted in stats.embeddingHealth).');
  }
  noteZeroVectors(1, `no backend (openaiDead=${openaiEmbeddingDead}, cohereDead=${cohereEmbeddingDead}, localDead=${localEmbeddingDead})`);
  return { embedding: zeroVector(), model: "none" };
}

/**
 * Embed multiple texts in a single API call (much cheaper).
 * Returns array of embeddings in same order as inputs.
 * Falls back to Cohere embed-v4.0 per-batch when OpenAI fails.
 */
export async function embedBatch(texts: string[]): Promise<number[][]> {
  return (await embedBatchDetailed(texts)).embeddings;
}

export async function embedBatchDetailed(
  texts: string[],
  inputType: "search_document" | "search_query" = "search_document",
): Promise<{ embeddings: number[][]; model: string }> {
  if (texts.length === 0) return { embeddings: [], model: "none" };
  if (!embeddingsAllowed()) return { embeddings: texts.map(() => zeroVector()), model: "none" };

  // Split into batches of BATCH_SIZE
  const batches: Array<{ index: number; texts: string[] }> = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const batch = texts.slice(i, i + BATCH_SIZE).map(t => {
      if (!t || t.trim().length === 0) return " "; // OpenAI rejects empty strings
      return t.slice(0, 30000);
    });
    batches.push({ index: i, texts: batch });
  }

  // Process batches with controlled concurrency (MAX_CONCURRENT_BATCHES parallel)
  const allResults: Array<{ startIndex: number; embeddings: number[][]; model: string }> = [];
  for (let i = 0; i < batches.length; i += MAX_CONCURRENT_BATCHES) {
    const wave = batches.slice(i, i + MAX_CONCURRENT_BATCHES);
    const waveResults = await Promise.allSettled(
      wave.map(async (batch) => {
        // One batch, one backend — tried in configured order.
        for (const backend of embeddingBackendOrder()) {
          const v = await embedWith(backend, batch.texts, inputType);
          if (v && v.length === batch.texts.length && v.every(x => x.length === EMBEDDING_DIMS)) {
            return { startIndex: batch.index, embeddings: v, model: MODEL_OF[backend] };
          }
        }
        throw new Error(`no embedding backend produced vectors (order: ${embeddingBackendOrder().join('→')})`);
      }),
    );

    for (let j = 0; j < waveResults.length; j++) {
      const result = waveResults[j];
      if (result.status === 'fulfilled') {
        allResults.push(result.value);
      } else {
        // v13 pin (directive 2026-12-20): a failed PINNED backend is
        // capability_insufficient — propagate, never zero-fill, never fail over.
        if (embeddingProviderPin()) {
          throw new Error(`capability_insufficient: pinned embedding provider '${embeddingProviderPin()}' failed mid-run — ${String(result.reason?.message || result.reason).slice(0, 120)}`);
        }
        // Fill failed batch with zero vectors
        const failedBatch = wave[j];
        console.error(`[SemanticEngine] Batch embed failed (batch at offset ${failedBatch.index}): ${result.reason?.message || result.reason}`);
        noteZeroVectors(failedBatch.texts.length, String(result.reason?.message || result.reason || 'batch failed'));
        allResults.push({
          startIndex: failedBatch.index,
          embeddings: failedBatch.texts.map(() => new Array(EMBEDDING_DIMS).fill(0)),
          model: "none",
        });
      }
    }
  }

  // Reassemble in order
  allResults.sort((a, b) => a.startIndex - b.startIndex);
  const results: number[][] = [];
  const models = new Set<string>();
  for (const r of allResults) {
    results.push(...r.embeddings);
    if (r.model !== "none") models.add(r.model);
  }
  const model = models.size === 1 ? [...models][0] : models.size > 1 ? "mixed" : "none";

  return { embeddings: results, model };
}

// ============================================================================
// COSINE SIMILARITY
// ============================================================================

/**
 * Compute cosine similarity between two vectors.
 * Returns value between -1 and 1 (typically 0 to 1 for normalized embeddings).
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}

// ============================================================================
// SOURCE EMBEDDING (at ingestion time)
// ============================================================================

/**
 * Embed a source's title + abstract and store in DB.
 * Should be called during SCOUT/INDEX phase.
 */
export async function embedSource(sourceId: string): Promise<void> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, title: true, abstract: true, embeddings: true, embeddingModel: true },
  });

  if (!source) return;

  // Skip if already embedded with the backend we'd use right now.
  const expectedModel = activeEmbeddingModel();
  if (source.embeddings.length === EMBEDDING_DIMS && source.embeddingModel === expectedModel) {
    return;
  }

  const text = `${source.title}\n\n${source.abstract || ""}`.trim();
  const { embedding, model } = await embedTextDetailed(text);

  await prisma.source.update({
    where: { id: sourceId },
    data: {
      embeddings: embedding,
      embeddingModel: model,
    },
  });

  // F-B16: Also write to native pgvector column (best-effort, non-blocking)
  const vectorLiteral = `[${embedding.join(",")}]`;
  prisma.$executeRawUnsafe(
    `UPDATE "Source" SET ${embeddingStoreColumn()} = '${vectorLiteral}'::vector WHERE id = '${sourceId.replace(/'/g, "''")}'`
  ).catch((err: unknown) => {
    console.warn(`[SemanticEngine] pgvector write failed for ${sourceId}:`, err instanceof Error ? err.message : String(err));
  });
}

/**
 * Batch embed multiple sources. Much more efficient than one-by-one.
 * Returns count of newly embedded sources.
 */
export async function embedSourcesBatch(sourceIds: string[]): Promise<{ embedded: number; skipped: number; failed: number }> {
  // Zero-cost rehearsal: skip embeddings entirely — no OpenAI/Cohere spend and
  // no pointless DB reads. Ranking degrades to keyword-based for the rehearsal.
  if (!embeddingsAllowed()) {
    console.log(`[SemanticEngine] FREE RUN — skipping embeddings for ${sourceIds.length} sources`);
    return { embedded: 0, skipped: sourceIds.length, failed: 0 };
  }
  // Query sources in chunks to avoid loading 4000 rows at once
  const CHUNK_QUERY = 500;
  let allSources: Array<{ id: string; title: string; abstract: string | null; embeddings: number[]; embeddingModel: string | null }> = [];
  for (let i = 0; i < sourceIds.length; i += CHUNK_QUERY) {
    const chunk = sourceIds.slice(i, i + CHUNK_QUERY);
    const sources = await prisma.source.findMany({
      where: { id: { in: chunk } },
      select: { id: true, title: true, abstract: true, embeddings: true, embeddingModel: true },
    });
    allSources.push(...sources);
  }

  // Filter out sources already embedded with the backend we'd use right now
  const expectedModel = activeEmbeddingModel();
  const needsEmbedding = allSources.filter(
    s => s.embeddings.length !== EMBEDDING_DIMS || s.embeddingModel !== expectedModel
  );

  if (needsEmbedding.length === 0) {
    return { embedded: 0, skipped: allSources.length, failed: 0 };
  }

  console.log(`[SemanticEngine] Embedding ${needsEmbedding.length} sources (${allSources.length - needsEmbedding.length} already done)...`);

  const texts = needsEmbedding.map(s => `${s.title}\n\n${s.abstract || ""}`.trim());
  const { embeddings, model: embedModel } = await embedBatchDetailed(texts);

  let embedded = 0;
  let failed = 0;

  // Update DB in chunks to avoid huge transactions
  for (let i = 0; i < needsEmbedding.length; i += DB_UPDATE_CHUNK) {
    const chunk = needsEmbedding.slice(i, i + DB_UPDATE_CHUNK);
    const chunkUpdates: any[] = [];

    for (let j = 0; j < chunk.length; j++) {
      const source = chunk[j];
      const embedding = embeddings[i + j];
      if (!embedding || embedding.every(v => v === 0)) {
        failed++;
        continue;
      }
      chunkUpdates.push(
        prisma.source.update({
          where: { id: source.id },
          data: { embeddings: embedding, embeddingModel: embedModel === "mixed" ? "none" : embedModel },
        }),
      );
    }

    if (chunkUpdates.length > 0) {
      try {
        await prisma.$transaction(chunkUpdates as any);
        embedded += chunkUpdates.length;
      } catch (err) {
        console.warn(`[SemanticEngine] DB update chunk failed, trying individual updates:`, err instanceof Error ? err.message : String(err));
        // Fallback: individual updates
        for (const u of chunkUpdates) {
          try { await u; embedded++; } catch { failed++; }
        }
      }
    }

    // Progress log every 500 sources
    if ((i + DB_UPDATE_CHUNK) % 500 === 0 || i + DB_UPDATE_CHUNK >= needsEmbedding.length) {
      console.log(`[SemanticEngine] Embedding progress: ${Math.min(i + DB_UPDATE_CHUNK, needsEmbedding.length)}/${needsEmbedding.length}`);
    }
  }

  // Write to pgvector column in chunks (best-effort, non-blocking but awaited)
  for (let i = 0; i < needsEmbedding.length; i += DB_UPDATE_CHUNK) {
    const chunk = needsEmbedding.slice(i, i + DB_UPDATE_CHUNK);
    const pgvectorPromises: Promise<void>[] = [];
    for (let j = 0; j < chunk.length; j++) {
      const embedding = embeddings[i + j];
      if (!embedding || embedding.every(v => v === 0)) continue;
      const source = chunk[j];
      const vectorLiteral = `[${embedding.join(",")}]`;
      pgvectorPromises.push(
        prisma.$executeRawUnsafe(
          `UPDATE "Source" SET ${embeddingStoreColumn()} = '${vectorLiteral}'::vector WHERE id = '${source.id.replace(/'/g, "''")}'`
        ).then(() => {}).catch((err: unknown) => {
          // pgvector write failure is non-blocking — embeddings[] fallback still works
        }),
      );
    }
    await Promise.allSettled(pgvectorPromises);
  }

  console.log(`[SemanticEngine] Embedded ${embedded} sources, ${failed} failed`);

  return {
    embedded,
    skipped: allSources.length - needsEmbedding.length,
    failed,
  };
}

/** Vector-store WHERE filters for the semantic search SQL — extracted pure
 *  so the regression test can lock the v2 contract: in embedding_v2 mode the
 *  column IS the vector-space guarantee (mass re-embedded, bit-validated),
 *  so NO embeddingModel equality filter applies. In legacy mode the model
 *  equality stays mandatory — cross-model cosine is meaningless. */
export function vectorStoreFilters(storeCol: 'embedding' | 'embedding_v2', queryModel: string): string[] {
  if (storeCol === 'embedding_v2') return [];
  return [
    `s.embedding IS NOT NULL`,
    `s."embeddingModel" = '${queryModel.replace(/'/g, "''")}'`,
  ];
}

// ============================================================================
// SEMANTIC SEARCH
// ============================================================================

/**
 * Find the most semantically similar sources to a query.
 * Uses pgvector HNSW index (native SQL) when the vector column is populated,
 * falling back to in-memory cosine similarity if not yet migrated.
 */
export async function semanticSearch(
  query: string,
  options: {
    limit?: number;
    minSimilarity?: number;
    sourceIds?: string[];
    minQuality?: number;
    providers?: string[];
  } = {}
): Promise<Array<{ sourceId: string; similarity: number; title: string }>> {
  const { limit = 20, minSimilarity = 0.3, sourceIds, minQuality, providers } = options;

  const { embedding: queryEmbedding, model: queryModel } = await embedTextDetailed(query, "search_query");
  // A zero vector matches nothing meaningfully — bail out early.
  if (queryModel === "none") return [];
  const vectorLiteral = `[${queryEmbedding.join(",")}]`;

  // Try pgvector native SQL first (uses HNSW index — O(log n))
  try {
    type VecRow = { id: string; title: string; similarity: number };
    // Only compare vectors produced by the same embedding backend —
    // cross-model cosine similarity is meaningless.
    // v13 post-mortem (measured 2026-12-21): in v2 mode the COLUMN is the
    // space contract — every embedding_v2 row was mass-re-embedded in the
    // same nemotron space and validated bit-compatible across the pinned
    // providers. The legacy `embeddingModel` equality filter must NOT apply:
    // rows carry historical labels ('nemotron-3.5-embed-1b' for 42 415 of
    // them) while the query path reports the serving backend
    // ('nemotron-3.5-embed-1b-deepinfra') — the filter excluded 99.5% of the
    // corpus and retrieval yielded nothing 283/283 times in the v13 run.
    const extraFilters = vectorStoreFilters(embeddingStoreColumn(), queryModel);
    if (minQuality) extraFilters.push(`s."qualityScore" >= ${minQuality}`);
    if (providers && providers.length > 0) {
      const list = providers.map(p => `'${p.replace(/'/g, "''")}'`).join(",");
      extraFilters.push(`s.provider IN (${list})`);
    }
    if (sourceIds && sourceIds.length > 0) {
      const list = sourceIds.map(id => `'${id.replace(/'/g, "''")}'`).join(",");
      extraFilters.push(`s.id IN (${list})`);
    }
    const filterClause = extraFilters.length > 0 ? `WHERE ${extraFilters.join(" AND ")}` : "";

    const storeCol = embeddingStoreColumn();
    const notNullFilter = `s.${storeCol} IS NOT NULL`;
    const fullFilter = filterClause
      ? filterClause.replace('WHERE ', `WHERE ${notNullFilter} AND `)
      : `WHERE ${notNullFilter}`;
    const rows = await prisma.$queryRawUnsafe<VecRow[]>(`
      SELECT s.id, s.title,
             1 - (s.${storeCol} <=> '${vectorLiteral}'::vector) AS similarity
      FROM "Source" s
      ${fullFilter}
      ORDER BY s.${storeCol} <=> '${vectorLiteral}'::vector
      LIMIT ${limit * 2}
    `);

    const results = rows
      .map(r => ({ sourceId: r.id, title: r.title, similarity: Number(r.similarity) }))
      .filter(r => r.similarity >= minSimilarity)
      .slice(0, limit);

    if (results.length > 0) {
      console.log(`[SemanticEngine] pgvector search: ${results.length} results`);
      return results;
    }
    // 0 results with native vector → fall through to in-memory (migration pending)
  } catch (err: unknown) {
    console.warn(`[SemanticEngine] pgvector search failed, falling back to in-memory:`, err instanceof Error ? err.message : String(err));
  }

  // In-memory fallback (Float[] JSON column) — same-model vectors only.
  // v2 mode: no legacy-array fallback — embedding_v2 is the single validated
  // space; a pgvector failure surfaces instead of silently degrading recall.
  if (embeddingStoreColumn() === 'embedding_v2') {
    console.warn('[SemanticEngine] embedding_v2 mode: pgvector search yielded nothing — no legacy-array fallback by design');
    return [];
  }
  const where: any = { embeddings: { isEmpty: false }, embeddingModel: queryModel };
  if (sourceIds) where.id = { in: sourceIds };
  if (minQuality) where.qualityScore = { gte: minQuality };
  if (providers) where.provider = { in: providers };

  const sources = await prisma.source.findMany({
    where,
    select: { id: true, title: true, embeddings: true },
    take: 500,
    orderBy: { qualityScore: "desc" },
  });

  return sources
    .map(s => ({
      sourceId: s.id,
      title: s.title,
      similarity: cosineSimilarity(queryEmbedding, s.embeddings),
    }))
    .filter(s => s.similarity >= minSimilarity)
    .sort((a, b) => b.similarity - a.similarity)
    .slice(0, limit);
}

// ============================================================================
// HYBRID SEARCH: Dense (pgvector) + Sparse (Postgres full-text) + Reciprocal Rank Fusion
// Best practice 2026 (llmbestpractices.com):
//   Dense top-k: 20-30 (cheap, captures paraphrase/semantic match)
//   Sparse top-k: 20-30 (almost free, captures exact keywords/identifiers)
//   Merge with Reciprocal Rank Fusion (RRF)
//   Then cross-encoder rerank → top 5-8
// ============================================================================

/**
 * Reciprocal Rank Fusion (RRF).
 * Merges multiple ranked lists into a single ranking.
 * Formula: score(d) = Σ 1 / (k + rank_i(d))  where k=60 (standard)
 *
 * RRF is robust because it doesn't need scores — only ranks.
 * This makes it perfect for fusing dense (cosine similarity) + sparse (BM25/TS).
 */
export function reciprocalRankFusion(
  rankedLists: Array<Array<{ id: string; score?: number }>>,
  k: number = 60,
): Array<{ id: string; rrfScore: number }> {
  const rrfScores = new Map<string, number>();

  for (const list of rankedLists) {
    for (let rank = 0; rank < list.length; rank++) {
      const id = list[rank].id;
      const rrf = 1 / (k + rank + 1); // +1 because ranks are 0-indexed
      rrfScores.set(id, (rrfScores.get(id) || 0) + rrf);
    }
  }

  return Array.from(rrfScores.entries())
    .map(([id, rrfScore]) => ({ id, rrfScore }))
    .sort((a, b) => b.rrfScore - a.rrfScore);
}

/**
 * Sparse search using Postgres full-text search (tsvector).
 * This is the BM25 arm of hybrid retrieval — captures exact keyword matches
 * that dense embeddings might miss (e.g. specific identifiers, rare terms).
 *
 * Uses ILIKE fallback if no tsvector column exists.
 */
export async function sparseSearch(
  query: string,
  options: {
    limit?: number;
    sourceIds?: string[];
    minQuality?: number;
    providers?: string[];
  } = {},
): Promise<Array<{ sourceId: string; title: string; sparseScore: number }>> {
  const { limit = 30, sourceIds, minQuality, providers } = options;

  if (process.env.ENABLE_PG_FTS === '1') {
    const terms = query.match(/[\p{L}\p{N}]{3,}/gu)?.slice(0, 10);
    if (!terms?.length) return [];
    // Multilingual FTS (2026-12-06): the corpus is ~20% French plus es/pt/ru/tr.
    // Stemming must follow each ROW's language — an 'english'-only tsvector
    // mis-stems French lexemes and loses lexical recall on the corpus that
    // differentiates NomosX. The CASE expression must match the GIN index
    // expression exactly or the planner cannot use the index. When the lexical
    // cache is enabled, c.lex must have been built with the SAME per-row config
    // (see scripts/index/install-lexical-cache.sql) or rankings diverge.
    const cfg = `(CASE lower(coalesce(s.language,'en'))
      WHEN 'fr' THEN 'french'::regconfig
      WHEN 'es' THEN 'spanish'::regconfig
      WHEN 'pt' THEN 'portuguese'::regconfig
      WHEN 'de' THEN 'german'::regconfig
      WHEN 'it' THEN 'italian'::regconfig
      WHEN 'ru' THEN 'russian'::regconfig
      WHEN 'tr' THEN 'turkish'::regconfig
      ELSE 'english'::regconfig END)`;
    const cached = process.env.NOMOSX_FTS_CACHE === '1';
    const vector = cached ? 'c.lex' : `to_tsvector(${cfg}, coalesce(s.title,'') || ' ' || coalesce(s.abstract,''))`;
    const cacheJoin = cached ? 'JOIN public.source_lexical_cache c ON c.id=s.id' : '';
    // CRITICAL (2026-12-07 bench): the tsquery must be CONSTANT — independent
    // of any row column — or the planner cannot use the GIN and seq-scans
    // (measured: p50=337s on 1.4M rows when the query was parsed per-row with
    // the row's language config). The correct multilingual shape: documents
    // are stemmed per-row language (cfg above) while the query is the UNION
    // of its parsing in every supported language — a constant bitmapOr the
    // GIN serves directly. Recall is preserved (a French query term stems to
    // its French lexeme in the union), cross-language noise is bounded by
    // ts_rank_cd on the row's own vector.
    const FTS_QUERY_UNION = ['french', 'spanish', 'portuguese', 'german', 'italian', 'russian', 'turkish', 'english']
      .map(c => `to_tsquery('${c}'::regconfig, $1)`).join(' || ');
    // Recall/precision balance (2026-12-13): ANDing up to 10 terms matched
    // literally nothing (sparse contributed 0 on every measured query) —
    // but ORing common terms over 1.5M rows builds a bitmap of hundreds of
    // thousands of rows that ts_rank_cd then has to score (unbounded,
    // measured >60s). Viable shape: AND the few MOST DISCRIMINATING terms
    // (length is a cheap inverse-frequency proxy in academic English —
    // 'enforcement'/'regulatory' narrow the bitmap to thousands of rows the
    // GIN intersects in ms). Fewer than 2 long terms → fall back to OR of
    // what we have, the query is inherently narrow anyway.
    const selective = [...terms].sort((a, b) => b.length - a.length);
    const mandatory = selective.filter(t => t.length >= 6).slice(0, 3);
    const tsq = mandatory.length >= 2 ? mandatory.join(' & ') : terms.slice(0, 4).join(' | ');
    const params: unknown[] = [tsq, limit];
    const filters = [`${vector} @@ qq.q`, `s."deletedAt" IS NULL`];
    if (sourceIds?.length) filters.push(`s.id = ANY($${params.push(sourceIds)}::text[])`);
    if (providers?.length) filters.push(`s.provider = ANY($${params.push(providers)}::text[])`);
    if (minQuality !== undefined) filters.push(`s."qualityScore" >= $${params.push(minQuality)}`);
    const rows = await prisma.$queryRawUnsafe<{ id: string; title: string; score: number }[]>(`
      SELECT s.id, s.title, ts_rank_cd(${vector}, qq.q) AS score
      FROM "Source" s ${cacheJoin} CROSS JOIN (SELECT (${FTS_QUERY_UNION}) AS q) qq
      WHERE ${filters.join(' AND ')}
      ORDER BY score DESC, s.id LIMIT $2`, ...params);
    return rows.map(r => ({ sourceId: r.id, title: r.title, sparseScore: Number(r.score) }));
  }

  // Build ILIKE query — extracts keywords from the query and searches title + abstract
  const keywords = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length > 2)
    .slice(0, 10); // Top 10 keywords

  if (keywords.length === 0) return [];

  try {
    type SearchRow = { id: string; title: string; score: number };
    const conditions: string[] = [];
    const params: string[] = [];

    // Build OR conditions for each keyword
    for (const kw of keywords) {
      params.push(`%${kw.replace(/'/g, "''")}%`);
      conditions.push(`(s.title ILIKE $${params.length} OR s.abstract ILIKE $${params.length})`);
    }

    let whereClause = `WHERE (${conditions.join(' OR ')})`;
    if (sourceIds && sourceIds.length > 0) {
      const idList = sourceIds.map(id => `'${id.replace(/'/g, "''")}'`).join(',');
      whereClause += ` AND s.id IN (${idList})`;
    }
    if (minQuality) {
      whereClause += ` AND s."qualityScore" >= ${minQuality}`;
    }
    if (providers && providers.length > 0) {
      const provList = providers.map(p => `'${p.replace(/'/g, "''")}'`).join(',');
      whereClause += ` AND s.provider IN (${provList})`;
    }

    // Score = number of keyword matches (simple BM25-like scoring)
    const scoreExpr = keywords.map(kw => {
      const escaped = kw.replace(/'/g, "''");
      return `CASE WHEN s.title ILIKE '%${escaped}%' THEN 2 ELSE 0 END + CASE WHEN s.abstract ILIKE '%${escaped}%' THEN 1 ELSE 0 END`;
    }).join(' + ');

    const rows = await prisma.$queryRawUnsafe<SearchRow[]>(`
      SELECT s.id, s.title, (${scoreExpr}) AS score
      FROM "Source" s
      ${whereClause}
      ORDER BY score DESC
      LIMIT ${limit}
    `);

    return rows.map(r => ({
      sourceId: r.id,
      title: r.title,
      sparseScore: Number(r.score),
    }));
  } catch (err) {
    console.warn('[SemanticEngine] Sparse search failed:', err instanceof Error ? err.message : String(err));
    return [];
  }
}

/**
 * Hybrid search: combines dense (pgvector) + sparse (full-text) via Reciprocal Rank Fusion.
 *
 * This is the 2026 best practice (llmbestpractices.com):
 * - Dense retrieval captures semantic similarity (paraphrase, synonyms)
 * - Sparse retrieval captures exact matches (identifiers, rare terms)
 * - RRF merges them robustly without needing score calibration
 *
 * Result: captures both "the database that ships with the OS" (sparse)
 * AND "embedded database for mobile" (dense) → both map to SQLite.
 */
export async function hybridSearch(
  query: string,
  options: {
    limit?: number;
    minSimilarity?: number;
    sourceIds?: string[];
    minQuality?: number;
    providers?: string[];
  } = {},
): Promise<Array<{ sourceId: string; title: string; hybridScore: number; denseRank?: number; sparseRank?: number }>> {
  const { limit = 30 } = options;

  // Run dense + sparse in parallel
  const [denseResults, sparseResults] = await Promise.all([
    semanticSearch(query, { ...options, limit: limit * 2 }),
    sparseSearch(query, { ...options, limit: limit * 2 }),
  ]);

  // Convert to ranked lists for RRF
  const denseRanked = denseResults.map(r => ({ id: r.sourceId, score: r.similarity }));
  const sparseRanked = sparseResults.map(r => ({ id: r.sourceId, score: r.sparseScore }));

  // Fuse with Reciprocal Rank Fusion
  const fused = reciprocalRankFusion([denseRanked, sparseRanked]);

  // Build result with rank info
  const denseRankMap = new Map(denseResults.map((r, i) => [r.sourceId, i + 1]));
  const sparseRankMap = new Map(sparseResults.map((r, i) => [r.sourceId, i + 1]));
  const titleMap = new Map([
    ...denseResults.map(r => [r.sourceId, r.title] as const),
    ...sparseResults.map(r => [r.sourceId, r.title] as const),
  ]);

  const results = fused.slice(0, limit).map(f => ({
    sourceId: f.id,
    title: titleMap.get(f.id) || '',
    hybridScore: f.rrfScore,
    denseRank: denseRankMap.get(f.id),
    sparseRank: sparseRankMap.get(f.id),
  }));

  console.log(`[SemanticEngine] Hybrid search: dense=${denseResults.length}, sparse=${sparseResults.length}, fused=${results.length}`);

  return results;
}

// ============================================================================
// HYBRID RELEVANCE SCORER (replaces keyword-only scorer)
// ============================================================================

export interface HybridRelevanceScore extends RelevanceScore {
  semanticScore: number;       // Pure cosine similarity
  keywordScore: number;        // Traditional keyword overlap
  metadataScore: number;       // Citation count, quality, recency
  hybridScore: number;         // Final weighted combination
}

/**
 * Hybrid relevance scoring: combines semantic embeddings + keyword matching + metadata.
 * This replaces the old n-gram-only scorer with a much more intelligent approach.
 * 
 * Weights:
 * - Semantic similarity: 45% (the core intelligence upgrade)
 * - Keyword overlap: 25% (still useful for exact term matching)
 * - Metadata signals: 15% (citations, quality score, recency)
 * - Field/topic match: 15% (domain alignment)
 */
export async function scoreRelevanceHybrid(
  source: SourceForScoring & { embeddings?: number[] },
  queryEmbedding: number[],
  enhancedQuery: EnhancedQuery
): Promise<HybridRelevanceScore> {
  const title = (source.title || "").toLowerCase();
  const abstract = (source.abstract || "").toLowerCase();

  // 1. SEMANTIC SIMILARITY (45%)
  let semanticScore = 0;
  if (source.embeddings && source.embeddings.length === EMBEDDING_DIMS) {
    semanticScore = Math.max(0, cosineSimilarity(queryEmbedding, source.embeddings));
  }

  // 2. KEYWORD OVERLAP (25%)
  const queryKeywords = enhancedQuery.keywords.map(k => k.toLowerCase());
  const fullText = `${title} ${abstract}`;
  const keywordHits = queryKeywords.filter(kw => fullText.includes(kw)).length;
  const keywordScore = Math.min(1.0, keywordHits / Math.max(1, queryKeywords.length));

  // 3. METADATA SIGNALS (15%)
  let metadataScore = 0.5; // Neutral default
  const currentYear = new Date().getFullYear();

  // Citation impact (log scale)
  if (source.citationCount && source.citationCount > 0) {
    metadataScore += Math.min(0.25, Math.log10(source.citationCount) / 16); // log10(10000) = 4, /16 = 0.25
  }

  // Recency bonus
  if (source.year) {
    const age = currentYear - source.year;
    if (age <= 2) metadataScore += 0.15;
    else if (age <= 5) metadataScore += 0.10;
    else if (age <= 10) metadataScore += 0.05;
  }

  // Quality score bonus
  if ((source as any).qualityScore) {
    metadataScore += ((source as any).qualityScore / 100) * 0.10;
  }

  metadataScore = Math.min(1.0, metadataScore);

  // 4. FIELD/TOPIC MATCH (15%)
  const sourceTopics = (source.topics || []).map(t => t.toLowerCase());
  const queryTopics = enhancedQuery.topics.map(t => t.toLowerCase());
  const matchingTopics = sourceTopics.filter(st =>
    queryTopics.some(qt => st.includes(qt) || qt.includes(st))
  ).length;
  const fieldMatch = sourceTopics.length === 0
    ? 0.5
    : Math.min(1.0, matchingTopics / Math.max(1, queryTopics.length));

  // HYBRID SCORE
  const hybridScore =
    semanticScore * 0.45 +
    keywordScore * 0.25 +
    metadataScore * 0.15 +
    fieldMatch * 0.15;

  const explanation = `Semantic: ${(semanticScore * 100).toFixed(0)}% | Keyword: ${(keywordScore * 100).toFixed(0)}% | Meta: ${(metadataScore * 100).toFixed(0)}% | Field: ${(fieldMatch * 100).toFixed(0)}% → Hybrid: ${(hybridScore * 100).toFixed(0)}%`;

  return {
    overall: hybridScore,
    topicOverlap: keywordScore,
    fieldMatch,
    temporalRelevance: metadataScore,
    semanticSimilarity: semanticScore,
    explanation,
    semanticScore,
    keywordScore,
    metadataScore,
    hybridScore,
  };
}

/**
 * Score and filter a batch of sources using hybrid relevance.
 * Embeds the query once, then scores all sources.
 */
export async function filterByRelevanceHybrid(
  sources: Array<SourceForScoring & { id: string; embeddings?: number[] }>,
  enhancedQuery: EnhancedQuery,
  minRelevance = 0.35
): Promise<Array<{ source: SourceForScoring & { id: string }; score: HybridRelevanceScore }>> {
  // Embed query once
  const queryText = `${enhancedQuery.enhanced}\n${enhancedQuery.keywords.join(" ")}`;
  const queryEmbedding = await embedText(queryText);

  // Score all sources
  const scored = await Promise.all(
    sources.map(async (source) => ({
      source,
      score: await scoreRelevanceHybrid(source, queryEmbedding, enhancedQuery),
    }))
  );

  return scored
    .filter(item => item.score.hybridScore >= minRelevance)
    .sort((a, b) => b.score.hybridScore - a.score.hybridScore);
}

// ============================================================================
// EMBEDDING MAINTENANCE
// ============================================================================

/**
 * Embed all sources that don't have embeddings yet.
 * Useful for backfilling existing data.
 */
export async function backfillEmbeddings(
  limit = 200
): Promise<{ embedded: number; remaining: number }> {
  const unembedded = await prisma.source.findMany({
    where: {
      OR: [
        { embeddings: { isEmpty: true } },
        { embeddingModel: { not: activeEmbeddingModel() } },
      ],
    },
    select: { id: true },
    take: limit,
    orderBy: { qualityScore: 'desc' }, // Prioritize high-quality sources
  });

  if (unembedded.length === 0) {
    return { embedded: 0, remaining: 0 };
  }

  const result = await embedSourcesBatch(unembedded.map(s => s.id));

  // Count remaining
  const remaining = await prisma.source.count({
    where: {
      OR: [
        { embeddings: { isEmpty: true } },
        { embeddingModel: { not: activeEmbeddingModel() } },
      ],
    },
  });

  console.log(`[SemanticEngine] Backfill: ${result.embedded} embedded, ${remaining} remaining`);

  return { embedded: result.embedded, remaining };
}

/**
 * Get embedding stats for monitoring
 */
export async function getEmbeddingStats(): Promise<{
  total: number;
  embedded: number;
  unembedded: number;
  model: string;
  coverage: number;
}> {
  const [total, embedded] = await Promise.all([
    prisma.source.count(),
    prisma.source.count({ where: { embeddings: { isEmpty: false }, embeddingModel: activeEmbeddingModel() } }),
  ]);

  return {
    total,
    embedded,
    unembedded: total - embedded,
    model: activeEmbeddingModel(),
    coverage: total > 0 ? embedded / total : 0,
  };
}
