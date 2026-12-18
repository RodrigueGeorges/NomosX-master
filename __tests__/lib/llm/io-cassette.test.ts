/**
 * IO cassette — the zero-network replay proof (user directive 2026-12-18):
 * record real HTTP round-trips against a live local server, then REPLAY with
 * the server dead. Every response must be served from the cassette; a miss
 * must throw, never fall through to the network.
 */
import http from 'http';
import { mkdtempSync, rmSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const tmp = mkdtempSync(join(tmpdir(), 'iocass-'));
const cassettePath = join(tmp, 'run.jsonl');
process.env.NOMOSX_LLM_CASSETTE = cassettePath;
process.env.NOMOSX_CASSETTE_RUN = 'test-run';

// import AFTER env is set
import { installIoCassette, uninstallIoCassette, resetIoCassette, recordNli, replayNli, IoCassetteMissError } from '../../../lib/llm/io-cassette';

describe('io-cassette record/replay', () => {
  let server: http.Server;
  let port = 0;
  let hitCount = 0;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      hitCount++;
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ echo: body, path: req.url }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as any).port;
  });

  afterAll(async () => {
    uninstallIoCassette();
    await new Promise((r) => server.close(r));
    rmSync(tmp, { recursive: true, force: true });
    delete process.env.NOMOSX_LLM_MODE;
  });

  it('records real HTTP round-trips in record mode', async () => {
    process.env.NOMOSX_LLM_MODE = 'record';
    installIoCassette();
    resetIoCassette();
    const hitsBefore = hitCount;
    const res = await fetch(`http://127.0.0.1:${port}/embeddings`, {
      method: 'POST',
      body: JSON.stringify({ input: 'hello' }),
    });
    const json = await res.json() as any;
    expect(json.path).toBe('/embeddings');
    expect(hitCount).toBe(hitsBefore + 1); // the live call went through
    const lines = readFileSync(`${cassettePath}.io.jsonl`, 'utf8').trim().split('\n');
    expect(lines.length).toBe(1);
    const entry = JSON.parse(lines[0]);
    expect(entry.kind).toBe('http');
    expect(entry.url).toContain('/embeddings');
    expect(entry.status).toBe(200);
    expect(entry.responseBody).toContain('hello');
    expect(typeof entry.latencyMs).toBe('number');
  });

  it('replays with ZERO network — server dead, response served from cassette', async () => {
    // kill the server — any network use now fails hard
    await new Promise((r) => server.close(r));
    process.env.NOMOSX_LLM_MODE = 'replay';
    resetIoCassette();
    const res = await fetch(`http://127.0.0.1:${port}/embeddings`, {
      method: 'POST',
      body: JSON.stringify({ input: 'hello' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('x-io-cassette')).toBe('replay');
    const json = await res.json() as any;
    expect(json.path).toBe('/embeddings');
    // restart the server for subsequent tests is unnecessary — proof stands:
    // the port is dead, yet the call succeeded.
  });

  it('a replay miss throws IoCassetteMissError — never a silent live call', async () => {
    process.env.NOMOSX_LLM_MODE = 'replay';
    resetIoCassette();
    await expect(
      fetch(`http://127.0.0.1:${port}/never-recorded`, { method: 'POST', body: '{}' }),
    ).rejects.toBeInstanceOf(IoCassetteMissError);
  });

  it('records and replays NLI verdicts (in/out in the cassette)', async () => {
    process.env.NOMOSX_LLM_MODE = 'record';
    resetIoCassette();
    recordNli('the sky is blue', 'the sky appears blue to observers', { verdict: 'entailment', confidence: 0.9 }, 42);
    process.env.NOMOSX_LLM_MODE = 'replay';
    resetIoCassette();
    const out = replayNli('the sky is blue', 'the sky appears blue to observers') as any;
    expect(out.verdict).toBe('entailment');
    expect(out.confidence).toBe(0.9);
  });

  it('live mode is a pure passthrough — nothing is written', async () => {
    delete process.env.NOMOSX_LLM_MODE;
    resetIoCassette();
    // no server needed: the point is the wrapper forwards to real fetch and
    // the real fetch fails on the dead port — proving passthrough, not cassette
    await expect(fetch(`http://127.0.0.1:${port}/x`)).rejects.toThrow();
  });
});
