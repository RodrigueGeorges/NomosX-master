/**
 * FLoRA, the FORRT Library of Reproduction and Replication Attempts (CC BY 4.0,
 * forrt.org/replication-hub/flora), read from a local copy.
 * A failed replication does not prove a finding false: it is told, never used to delete.
 */
import { existsSync, readFileSync } from 'node:fs';
import { normalDoi, parseCsv } from './retractions';

export interface Replication { successful: number; failed: number; mixed: number; latest: string }

export function replicationIndex(csv: string): Map<string, Replication> {
  const [head, ...rows] = parseCsv(csv.replace(/^\uFEFF/, ''));
  const col = (name: string) => {
    const i = head.indexOf(name);
    if (i < 0) throw new Error(`FLoRA file: column ${name} is missing`);
    return i;
  };
  const original = col('doi_o'), repeat = col('doi_r'), outcome = col('outcome_replication'), year = col('year_r');
  const out = new Map<string, Replication & { year: number }>();
  for (const r of rows) {
    const doi = normalDoi(r[original] ?? '');
    const result = r[outcome];
    if (!doi.startsWith('10.') || (result !== 'successful' && result !== 'failed' && result !== 'mixed')) continue;
    const e = out.get(doi) ?? { successful: 0, failed: 0, mixed: 0, latest: '', year: 0 };
    e[result]++;
    const y = Number(r[year]) || 0;
    const link = normalDoi(r[repeat] ?? '');
    if (y >= e.year && link.startsWith('10.')) { e.year = y; e.latest = link; }
    out.set(doi, e);
  }
  return out;
}

/** What a reader must be told, or undefined when nothing was contested. */
export function replicationNote(r: Replication | undefined): string | undefined {
  if (!r || !(r.failed || r.mixed)) return undefined;
  const parts = [[r.failed, 'failed'], [r.mixed, 'mixed'], [r.successful, 'successful']].filter(([n]) => n).map(([n, w]) => `${n} ${w}`);
  return `replication attempts on record: ${parts.join(', ')}${r.latest ? ` (latest https://doi.org/${r.latest})` : ''}, per FORRT FLoRA, CC BY 4.0`;
}

let cache: Map<string, Replication> | null | undefined;
/** undefined = nothing recorded, null = no local copy. */
export function replicationsLocally(doi: string, file = 'data/flora-validation/output/flora.csv'): Replication | undefined | null {
  if (cache === undefined) cache = existsSync(file) ? replicationIndex(readFileSync(file, 'utf8')) : null;
  return cache ? cache.get(normalDoi(doi)) : null;
}
