/**
 * Retraction Watch (CC0), read from a local copy so that no service has to
 * answer. `git clone https://gitlab.com/crossref/retraction-watch-data data/retraction-watch-data`
 */
import { existsSync, readFileSync } from 'node:fs';

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

export const normalDoi = (doi: string) => doi.trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '');

export function retractedDois(csv: string): Set<string> {
  const [head, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ''));
  const doi = head.indexOf('OriginalPaperDOI'), nature = head.indexOf('RetractionNature');
  if (doi < 0 || nature < 0) throw new Error('Retraction Watch file: unexpected columns');
  const out = new Set<string>();
  const reinstated = new Set<string>();
  for (const r of rows) {
    const d = normalDoi(r[doi] ?? '');
    if (!d.startsWith('10.')) continue;
    if (/^retraction$/i.test(r[nature] ?? '')) out.add(d);
    if (/^reinstatement$/i.test(r[nature] ?? '')) reinstated.add(d);
  }
  for (const d of reinstated) out.delete(d);
  return out;
}

let cache: Set<string> | null | undefined;
/** true or false from the local copy, null when there is none. */
export function retractedLocally(doi: string, file = 'data/retraction-watch-data/retraction_watch.csv'): boolean | null {
  if (cache === undefined) cache = existsSync(file) ? retractedDois(readFileSync(file, 'utf8')) : null;
  return cache ? cache.has(normalDoi(doi)) : null;
}
