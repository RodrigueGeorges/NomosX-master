/**
 * IO cassette — record/replay of every non-LLM wire the pipeline touches:
 * embeddings, reranker, MiniCheck, external source APIs (OpenAlex, scout
 * fetches, unpaywall...). Installed as a global fetch interceptor when
 * NOMOSX_LLM_MODE is record/replay, plus an explicit wrapper for the
 * in-process NLI engine (no wire to intercept).
 *
 * Purpose (user directive 2026-12-18): a paid run is recorded integrally so
 * the simulator replays it with ZERO network. A replay-mode fetch that has
 * no recorded entry throws IoCassetteMissError — never a silent live call.
 *
 * Storage: same JSONL directory as the LLM cassette — the file is
 * `<llm-cassette>.io.jsonl` next to NOMOSX_LLM_CASSETTE.
 *
 * Binary/elided bodies: PDFs and other non-textual payloads are recorded as
 * `{ elided: true, size }` — the reader's extracted readings are frozen
 * separately (frozen-inputs), so replay determinism does not depend on the
 * raw bytes. Textual bodies (json/xml/html/text) are recorded in full.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'fs';
import { dirname } from 'path';
import { createHash } from 'crypto';
import { cassetteFilePath, getLlmCassetteMode } from './cassette';

export class IoCassetteMissError extends Error {
  readonly key: string;
  constructor(key: string, what: string) {
    super(`[io-cassette] replay miss — no recorded response for ${what} (key=${key}). Zero-network replay refuses a live call.`);
    this.name = 'IoCassetteMissError';
    this.key = key;
  }
}

export interface IoCassetteEntry {
  kind: 'http' | 'nli';
  key: string;
  run?: string;
  method?: string;
  url?: string;
  requestBody?: string;
  status?: number;
  responseBody?: string;
  elided?: boolean;
  elidedSize?: number;
  latencyMs?: number;
  recordedAt: string;
  nliRequest?: { claim: string; sourceContent: string };
  nliResponse?: unknown;
}

function ioCassettePath(): string {
  return `${cassetteFilePath()}.io.jsonl`;
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

function appendEntry(entry: IoCassetteEntry): void {
  const path = ioCassettePath();
  mkdirSync(/* turbopackIgnore: true */ dirname(path), { recursive: true });
  appendFileSync(/* turbopackIgnore: true */ path, JSON.stringify(entry) + '\n', 'utf8');
}

// ---------------------------------------------------------------------------
// Replay store
// ---------------------------------------------------------------------------

let replayStore: { path: string; entries: Map<string, IoCassetteEntry[]> } | null = null;
let ioMissCount = 0;
export function getIoCassetteMissCount(): number { return ioMissCount; }

function loadStore(): Map<string, IoCassetteEntry[]> {
  const path = ioCassettePath();
  const wantRun = process.env.NOMOSX_CASSETTE_RUN || '';
  const cacheKey = `${path}#${wantRun}`;
  if (replayStore?.path === cacheKey) return replayStore.entries;
  const entries = new Map<string, IoCassetteEntry[]>();
  if (existsSync(/* turbopackIgnore: true */ path)) {
    for (const line of readFileSync(/* turbopackIgnore: true */ path, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as IoCassetteEntry;
        if (wantRun && e.run !== wantRun) continue;
        const q = entries.get(e.key) ?? [];
        q.push(e);
        entries.set(e.key, q);
      } catch { /* corrupt line — replay of its key misses loudly */ }
    }
  }
  replayStore = { path: cacheKey, entries };
  return entries;
}

function serveEntry(key: string, what: string): IoCassetteEntry {
  const q = loadStore().get(key);
  const entry = q?.shift();
  if (!entry) {
    ioMissCount++;
    throw new IoCassetteMissError(key, what);
  }
  return entry;
}

export function resetIoCassette(): void {
  replayStore = null;
  ioMissCount = 0;
}

// ---------------------------------------------------------------------------
// NLI wrapper — in-process engine, keyed by (claim, passage)
// ---------------------------------------------------------------------------

export function nliIoKey(claim: string, sourceContent: string): string {
  return hash(`nli\n${claim}\n${sourceContent}`);
}

export function recordNli(claim: string, sourceContent: string, response: unknown, latencyMs: number): void {
  if (getLlmCassetteMode() !== 'record') return;
  appendEntry({
    kind: 'nli',
    key: nliIoKey(claim, sourceContent),
    run: process.env.NOMOSX_CASSETTE_RUN || undefined,
    nliRequest: { claim, sourceContent },
    nliResponse: response,
    latencyMs,
    recordedAt: new Date().toISOString(),
  });
}

export function replayNli<T>(claim: string, sourceContent: string): T {
  const key = nliIoKey(claim, sourceContent);
  const entry = serveEntry(key, `nli("${claim.slice(0, 60)}")`);
  return entry.nliResponse as T;
}

// ---------------------------------------------------------------------------
// fetch interceptor
// ---------------------------------------------------------------------------

const TEXTUAL = /(^application\/(json|.*\+json|xml|x-www-form-urlencoded)|^text\/|javascript|csv)/i;
const MAX_TEXT_BYTES = 8 * 1024 * 1024; // textual bodies recorded in full up to 8MB

async function serializeRequestBody(body: any): Promise<string> {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (Buffer.isBuffer(body)) return body.toString('utf8');
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
  try { return String(body); } catch { return '[unserializable]'; }
}

function httpKey(method: string, url: string, body: string): string {
  return hash(`${method}\n${url}\n${body}`);
}

let installed = false;
const realFetch = globalThis.fetch;

/**
 * Install the fetch interceptor. Idempotent. Only active when the LLM
 * cassette mode is record/replay — in live mode the real fetch is untouched.
 */
export function installIoCassette(): void {
  if (installed) return;
  installed = true;
  // Installed unconditionally: the wrapper is a zero-cost passthrough in
  // live mode and reads the mode per-call, so module-load timing (ESM import
  // hoisting) cannot accidentally bypass recording.

  globalThis.fetch = (async (input: any, init?: any): Promise<Response> => {
    const mode = getLlmCassetteMode();
    if (mode === 'live') return realFetch(input, init);

    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    let bodyText = '';
    try { bodyText = await serializeRequestBody(init?.body ?? (input instanceof Request ? await input.clone().text() : '')); } catch { bodyText = '[unreadable]'; }
    const key = httpKey(method, url, bodyText);

    // Partial-cut replay passthrough (directive 2026-12-21): hosts listed in
    // NOMOSX_IO_LIVE_HOSTS (comma-separated substrings — e.g. the LLM
    // provider APIs a live-cut task calls, or the localhost quant-service
    // whose measurements are the point of the cut) always execute live.
    // Without this the zero-network replay contract would refuse the very
    // calls the live cut exists to make.
    const liveHosts = (process.env.NOMOSX_IO_LIVE_HOSTS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    if (liveHosts.length && liveHosts.some(h => url.includes(h))) {
      return realFetch(input, init);
    }

    if (mode === 'replay') {
      const entry = serveEntry(key, `${method} ${url.slice(0, 120)}`);
      const body = entry.elided ? '' : (entry.responseBody ?? '');
      return new Response(body, {
        status: entry.status ?? 200,
        headers: { 'content-type': 'application/json', 'x-io-cassette': 'replay' },
      });
    }

    // record — pass through, then capture
    const start = Date.now();
    let response: Response;
    try {
      response = await realFetch(input, init);
    } catch (err) {
      appendEntry({
        kind: 'http', key, run: process.env.NOMOSX_CASSETTE_RUN || undefined,
        method, url, requestBody: bodyText.slice(0, 32768),
        status: 0, responseBody: `__FETCH_ERROR__ ${err instanceof Error ? err.message : String(err)}`,
        latencyMs: Date.now() - start, recordedAt: new Date().toISOString(),
      });
      throw err;
    }
    const contentType = response.headers.get('content-type') ?? '';
    const contentLength = Number(response.headers.get('content-length') ?? 0);
    const isTextual = TEXTUAL.test(contentType) || contentType === '';
    const tooBig = contentLength > MAX_TEXT_BYTES;

    if (!isTextual || tooBig) {
      appendEntry({
        kind: 'http', key, run: process.env.NOMOSX_CASSETTE_RUN || undefined,
        method, url, requestBody: bodyText.slice(0, 32768),
        status: response.status, elided: true, elidedSize: contentLength || undefined,
        latencyMs: Date.now() - start, recordedAt: new Date().toISOString(),
      });
      return response;
    }

    try {
      const clone = response.clone();
      const text = await clone.text();
      if (text.length > MAX_TEXT_BYTES) {
        appendEntry({
          kind: 'http', key, run: process.env.NOMOSX_CASSETTE_RUN || undefined,
          method, url, requestBody: bodyText.slice(0, 32768),
          status: response.status, elided: true, elidedSize: text.length,
          latencyMs: Date.now() - start, recordedAt: new Date().toISOString(),
        });
      } else {
        appendEntry({
          kind: 'http', key, run: process.env.NOMOSX_CASSETTE_RUN || undefined,
          method, url, requestBody: bodyText.slice(0, 32768),
          status: response.status, responseBody: text,
          latencyMs: Date.now() - start, recordedAt: new Date().toISOString(),
        });
      }
    } catch { /* capture failure must never break the live call */ }
    return response;
  }) as typeof fetch;
}

/** Test helper: uninstall (restore real fetch). */
export function uninstallIoCassette(): void {
  if (installed) {
    globalThis.fetch = realFetch;
    installed = false;
  }
}
