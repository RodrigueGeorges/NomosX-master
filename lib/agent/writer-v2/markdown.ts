/** Minimal Markdown handling: blocks, sentences, fact tags. */

export type BlockKind = 'heading' | 'text' | 'item' | 'table' | 'slot';
export interface Block { kind: BlockKind; text: string; section: string }

export function parseBlocks(markdown: string): Block[] {
  const blocks: Block[] = [];
  let section = '';
  for (const raw of markdown.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#{1,4}\s/.test(line)) {
      section = line.replace(/^#+\s*/, '');
      blocks.push({ kind: 'heading', text: line, section });
    } else if (/^\{\{.*\}\}$/.test(line)) blocks.push({ kind: 'slot', text: line, section });
    else if (line.startsWith('|')) blocks.push({ kind: 'table', text: line, section });
    else if (/^([-*]|\d+\.)\s/.test(line)) blocks.push({ kind: 'item', text: line, section });
    else {
      const last = blocks[blocks.length - 1];
      // A soft-wrapped paragraph stays one block; a blank line starts a new one.
      if (last?.kind === 'text' && rawFollows(markdown, last.text, raw)) last.text += ` ${line}`;
      else blocks.push({ kind: 'text', text: line, section });
    }
  }
  return blocks;
}

function rawFollows(markdown: string, previous: string, line: string): boolean {
  const tail = previous.slice(-40);
  return markdown.includes(`${tail}\n${line}`);
}

export function renderBlocks(blocks: Block[]): string {
  let out = '';
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    const tight = prev && prev.kind === b.kind && (b.kind === 'item' || b.kind === 'table');
    out += i === 0 ? b.text : `${tight ? '\n' : '\n\n'}${b.text}`;
  });
  return out;
}

const ABBREVIATION = /(?:\b(?:Mr|Mrs|Ms|Dr|Prof|Gen|Sen|Rep|St|vs|No|Jr|Sr|Inc|Co|Ltd|e\.g|i\.e|U\.S|U\.K|U\.N|E\.U|a\.m|p\.m)|\b[A-Z])\.$/;

/** "... in March. [F12]" becomes "... in March [F12]." */
export function normalizeTags(text: string): string {
  return text
    .replace(/([.!?])\s*((?:\[F\d+(?:\s*,\s*F\d+)*\]\s*)+)/g, (_, end, tags) => ` ${tags.trim()}${end} `)
    .replace(/\s+([.!?,;:])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
}

export function sentencesOf(text: string): string[] {
  const body = normalizeTags(text.replace(/^([-*]|\d+\.)\s+/, ''));
  const out: string[] = [];
  let current = '';
  for (const part of body.split(/(?<=[.!?]["”’)]?(?:\*\*)?)\s+(?=["“‘(*]*[A-Z0-9])/)) {
    current = current ? `${current} ${part}` : part;
    if (ABBREVIATION.test(part.trim())) continue;
    out.push(current.trim());
    current = '';
  }
  if (current) out.push(current.trim());
  return out.filter(s => s.replace(/[^A-Za-z0-9]/g, '').length > 1);
}

export function tagsOf(sentence: string): string[] {
  return [...new Set([...sentence.matchAll(/\[(F\d+(?:\s*,\s*F\d+)*)\]/g)].flatMap(m => m[1].split(/\s*,\s*/)))];
}

export function plain(sentence: string): string {
  return sentence.replace(/\s*\[F\d+(?:\s*,\s*F\d+)*\]/g, '').replace(/\*\*?/g, '').replace(/\s+([.,;:!?])/g, '$1').trim();
}

const wordsOf = (s: string) => s.toLowerCase().replace(/[’']/g, "'").match(/[\p{L}\p{N}']+/gu) ?? [];

/** Longest run of identical consecutive words. Names count: the judge counts them. */
export function longestSharedRun(a: string, b: string): number {
  const x = wordsOf(a), y = wordsOf(b);
  let best = 0;
  let prev = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const row = new Array(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) {
      if (x[i - 1] === y[j - 1]) { row[j] = prev[j - 1] + 1; if (row[j] > best) best = row[j]; }
    }
    prev = row;
  }
  return best;
}

export const countWords = (markdown: string): number =>
  markdown.replace(/\[F?\d+(?:,\s*F?\d+)*\]/g, ' ').replace(/[#*|_-]/g, ' ').split(/\s+/).filter(Boolean).length;
