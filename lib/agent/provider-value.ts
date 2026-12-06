/**
 * Provider value — which sources actually make it into notes.
 * Retrieval volume is a vanity metric; a provider earns its keep (or its
 * bill) by the sources it contributes to PUBLISHED notes. Pure core +
 * DB loader; `scripts/index/provider-value.ts` prints the table.
 */

export interface ProviderValueRow { provider: string; retained: number; published: number; share: number }

/** Pure: retained = cited in any note; published = cited in a PUBLISHED one. */
export function computeProviderValue(
  notes: Array<{ status: string; sourceIds: string[] }>,
  providerOf: Map<string, string>,
): ProviderValueRow[] {
  const retained = new Map<string, Set<string>>();
  const published = new Map<string, Set<string>>();
  for (const n of notes) {
    for (const id of new Set(n.sourceIds)) {
      const p = providerOf.get(id) ?? 'unknown';
      if (!retained.has(p)) retained.set(p, new Set());
      retained.get(p)!.add(id);
      if (n.status === 'PUBLISHED' || n.status === 'CORRECTED') {
        if (!published.has(p)) published.set(p, new Set());
        published.get(p)!.add(id);
      }
    }
  }
  const totalPub = [...published.values()].reduce((a, s) => a + s.size, 0) || 1;
  return [...retained.entries()]
    .map(([provider, s]) => {
      const pub = published.get(provider)?.size ?? 0;
      return { provider, retained: s.size, published: pub, share: pub / totalPub };
    })
    .sort((a, b) => b.published - a.published || b.retained - a.retained);
}
