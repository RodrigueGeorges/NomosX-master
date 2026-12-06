/**
 * Editorial bench metrics — how far the automatic judge agrees with the
 * editor-in-chief's own labels, criterion by criterion. Pure functions, no
 * I/O, so the bench script stays thin and the maths stays tested.
 */

export const BENCH_CRITERIA = [
  'falsifiable_thesis',
  'scenario_probability',
  'required_elements',
  'ranked_sources',
  'counter_evidence',
  'conclusions_bounded',
  'decision_ready',
  'format_style',
] as const;

export type BenchCriterion = typeof BENCH_CRITERIA[number];

/** Cohen's kappa for two binary raters. 1 = perfect, 0 = chance, <0 = worse than chance. */
export function cohenKappa(a: boolean[], b: boolean[]): number | null {
  const n = Math.min(a.length, b.length);
  if (n === 0) return null;
  let agree = 0, aYes = 0, bYes = 0;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) agree++;
    if (a[i]) aYes++;
    if (b[i]) bYes++;
  }
  const po = agree / n;
  const pe = (aYes / n) * (bYes / n) + (1 - aYes / n) * (1 - bYes / n);
  if (pe === 1) return po === 1 ? 1 : 0;
  return (po - pe) / (1 - pe);
}

export interface AgreementRow {
  criterion: string;
  n: number;
  accuracy: number;
  kappa: number | null;
  /** Judge failed a note the editor passed — the costly error (a good note held). */
  falseHolds: number;
  /** Judge passed a note the editor failed — the dangerous error (a weak note published). */
  falsePasses: number;
}

export function agreement(criterion: string, human: boolean[], judge: boolean[]): AgreementRow {
  const n = Math.min(human.length, judge.length);
  let ok = 0, falseHolds = 0, falsePasses = 0;
  for (let i = 0; i < n; i++) {
    if (human[i] === judge[i]) ok++;
    else if (human[i]) falseHolds++;
    else falsePasses++;
  }
  return { criterion, n, accuracy: n ? ok / n : 0, kappa: cohenKappa(human.slice(0, n), judge.slice(0, n)), falseHolds, falsePasses };
}

/** Minimal CSV (comma, double-quote escaping) — the label sheet is edited by hand. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const rows: string[][] = [];
  let field = '', row: string[] = [], quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(c => c.length > 0)) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some(c => c.length > 0)) rows.push(row);
  const [header, ...body] = rows;
  if (!header) return [];
  return body.map(r => Object.fromEntries(header.map((h, i) => [h.trim(), (r[i] ?? '').trim()])));
}

export function toCsv(rows: Array<Record<string, string | number>>, header: string[]): string {
  const esc = (v: string | number) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header.join(','), ...rows.map(r => header.map(h => esc(r[h] ?? '')).join(','))].join('\n') + '\n';
}

/** "1/0", "yes/no", "oui/non", "y/n", "true/false" → boolean; blank → null (not labelled yet). */
export function parseLabel(v: string | undefined): boolean | null {
  const s = (v ?? '').trim().toLowerCase();
  if (!s) return null;
  if (['1', 'y', 'yes', 'o', 'oui', 'true', 'pass'].includes(s)) return true;
  if (['0', 'n', 'no', 'non', 'false', 'fail'].includes(s)) return false;
  return null;
}
