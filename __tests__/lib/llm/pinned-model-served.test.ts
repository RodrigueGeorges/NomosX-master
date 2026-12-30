/** @jest-environment node */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { assertPinnedModelServed } from '@/lib/llm/unified-llm';

const PINNED = 'nvidia/nemotron-3-ultra-550b-a55b:free';

describe('a pinned model is never silently replaced', () => {
  it('accepts the pinned family and unpinned calls', () => {
    expect(() => assertPinnedModelServed(PINNED, 'nvidia/nemotron-3-ultra-550b-a55b')).not.toThrow();
    expect(() => assertPinnedModelServed(undefined, 'meta/llama')).not.toThrow();
  });
  it('refuses an answer from another family', () => {
    expect(() => assertPinnedModelServed(PINNED, 'meta-llama/llama-4:free')).toThrow('was answered by');
  });
  it('sends no provider-side fallback for a pinned model', () => {
    const src = readFileSync(path.join(process.cwd(), 'lib/llm/unified-llm.ts'), 'utf8');
    expect(src).toContain('!request.forceModel && ep.modelFallbacks?.length');
  });
});
