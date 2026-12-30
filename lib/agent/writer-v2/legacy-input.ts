import type { Fact, SourceMeta, WriterInput } from './types';

/** Reads the fact bases and source files already produced by the fact chain. */
export function fromLegacy(question: string, today: string, facts: any[], sourceFiles: any[][]): WriterInput {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('today must be YYYY-MM-DD');
  const sources = new Map<string, SourceMeta>();
  for (const file of sourceFiles) {
    for (const s of file) {
      // Later files used refs "V<n>" in the base for a plain <n> in the source file.
      for (const ref of [String(s.srcRef), `V${s.srcRef}`]) {
        if (sources.has(ref) || !facts.some(f => String(f.srcRef) === ref)) continue;
        sources.set(ref, {
          srcRef: ref, title: String(s.title ?? ''), type: s.type ? String(s.type).replace(/_/g, ' ') : undefined,
          publisher: s.publisher, date: s.date ?? (s.year ? String(s.year) : undefined), url: s.url || undefined, text: s.text,
        });
      }
    }
  }
  const list: Fact[] = facts
    .filter(f => f.id && f.fait && f.extract)
    .map(f => ({ id: String(f.id), fait: String(f.fait), extract: String(f.extract), srcRef: String(f.srcRef), context: f.context ? String(f.context) : undefined }));
  const missing = [...new Set(list.map(f => f.srcRef))].filter(r => !sources.has(r));
  if (missing.length) throw new Error(`facts point to unknown sources: ${missing.join(', ')}`);
  return { question, today, facts: list, sources: [...sources.values()] };
}
