/**
 * relevance-screen — LLM fallback path (reranker unreachable in tests).
 * P0 étape 1: closed semantics — 0 off-topic and 1 tangential are dropped,
 * a missing index is dropped, and a failed screen drops every addition
 * (mode fermé) instead of returning null (the old fail-open contract).
 */

jest.mock('@/lib/llm/unified-llm', () => ({
  callLLM: jest.fn(),
}));

import { screenSourcesForRelevance } from '@/lib/agent/pipeline-steps/relevance-screen';
import { callLLM } from '@/lib/llm/unified-llm';

const mockLLM = callLLM as jest.Mock;
const addCost = jest.fn();

const candidates = [
  { id: 'a', title: 'Core paper', abstract: 'x' },
  { id: 'b', title: 'Adjacent topic', abstract: 'y' },
  { id: 'c', title: 'Spam', abstract: 'z' },
];

beforeEach(() => jest.clearAllMocks());

describe('screenSourcesForRelevance', () => {
  it('keeps only core (>=2); off-topic and tangential are dropped', async () => {
    mockLLM.mockResolvedValue({
      content: JSON.stringify({ scores: { '0': 3, '1': 1, '2': 0 } }),
      costUsd: 0.001,
    });
    const res = await screenSourcesForRelevance({ query: 'q', candidates, label: 'T', addCost });
    expect(res).not.toBeNull();
    expect([...res!.dropIds].sort()).toEqual(['b', 'c']);
    expect(res!.tangentialIds.size).toBe(0);
    expect(res!.correctCount).toBe(1);
    expect(res!.screened).toBe(3);
    expect(res!.method).toBe('llm-fallback');
  });

  it('fails CLOSED on empty/malformed scores — every addition dropped', async () => {
    mockLLM.mockResolvedValue({ content: 'not json', costUsd: 0 });
    const res = await screenSourcesForRelevance({ query: 'q', candidates, label: 'T', addCost });
    expect(res!.failedClosed).toBe(true);
    expect(res!.dropIds.size).toBe(3);
  });

  it('fails CLOSED when the LLM throws', async () => {
    mockLLM.mockRejectedValue(new Error('provider down'));
    const res = await screenSourcesForRelevance({ query: 'q', candidates, label: 'T', addCost });
    expect(res!.failedClosed).toBe(true);
    expect(res!.coreIds.size).toBe(0);
  });

  it('returns null only when there is nothing to screen', async () => {
    const res = await screenSourcesForRelevance({ query: 'q', candidates: [], label: 'T', addCost });
    expect(res).toBeNull();
  });
});
