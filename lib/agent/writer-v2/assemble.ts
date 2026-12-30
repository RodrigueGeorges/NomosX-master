import { SCENARIO_SLOT } from './draft';
import { plain, renderBlocks, sentencesOf, tagsOf, type Block } from './markdown';
import { scenarioTable } from './plan';
import type { Fact, ScenarioEstimate, SourceMeta } from './types';

const AI_LINE = 'This note was researched, drafted and checked with AI models.';

/** Fact ids become [n], numbered by first appearance. The code writes the bibliography. */
export function assemble(blocks: Block[], facts: Fact[], sources: SourceMeta[], scenarios: ScenarioEstimate[]): {
  note: string; sentenceMap: Array<{ sentence: string; facts: string[]; src: number[] }>;
} {
  const factById = new Map(facts.map(f => [f.id, f]));
  const srcByRef = new Map(sources.map(s => [s.srcRef, s]));
  const numbers = new Map<string, number>();
  const numberOf = (id: string) => {
    const ref = factById.get(id)!.srcRef;
    if (!numbers.has(ref)) numbers.set(ref, numbers.size + 1);
    return numbers.get(ref)!;
  };
  const sentenceMap: Array<{ sentence: string; facts: string[]; src: number[] }> = [];
  const out = blocks.map(b => {
    if (b.kind === 'slot' && b.text === SCENARIO_SLOT) return { ...b, text: scenarioTable(scenarios) };
    if (b.kind !== 'heading') {
      for (const s of sentencesOf(b.text)) {
        const ids = tagsOf(s);
        if (ids.length) sentenceMap.push({ sentence: plain(s), facts: ids, src: [...new Set(ids.map(numberOf))] });
      }
    }
    const text = b.text.replace(/((?:\s*\[F\d+(?:\s*,\s*F\d+)*\])+)/g, group =>
      ' ' + [...new Set(tagsOf(group).map(numberOf))].sort((x, y) => x - y).map(n => `[${n}]`).join(''));
    return { ...b, text };
  });
  const bibliography = [...numbers.entries()].map(([ref, n]) => {
    const s = srcByRef.get(ref);
    const parts = s ? [s.publisher, `*${s.title}*`, s.date].filter(Boolean).join(', ') : `Source ${ref}`;
    return `${n}. ${parts}.${s?.type ? ` ${s.type}.` : ''}${s?.url ? ` ${s.url}` : ''}${s?.replication ? ` Note: ${s.replication}.` : ''}`;
  });
  let note = renderBlocks(out);
  if (!note.includes(AI_LINE)) note += `\n\n${AI_LINE}`;
  return { note: `${note}\n\n## Sources\n\n${bibliography.join('\n')}\n`, sentenceMap };
}
