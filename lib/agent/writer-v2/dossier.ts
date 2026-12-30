import type { Fact, SourceMeta } from './types';

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MONTH_RE = MONTHS.join('|');

/** Best event date stated in the fact itself: YYYY-MM-DD, YYYY-MM, YYYY or ''. */
export function eventDate(text: string): string {
  const pad = (n: string | number) => String(n).padStart(2, '0');
  const month = (m: string) => pad(MONTHS.indexOf(m.toLowerCase()) + 1);
  let m = text.match(new RegExp(`\\b(${MONTH_RE})\\s+(\\d{1,2}),?\\s+(\\d{4})\\b`, 'i'));
  if (m) return `${m[3]}-${month(m[1])}-${pad(m[2])}`;
  m = text.match(new RegExp(`\\b(\\d{1,2})\\s+(${MONTH_RE})\\s+(\\d{4})\\b`, 'i'));
  if (m) return `${m[3]}-${month(m[2])}-${pad(m[1])}`;
  m = text.match(new RegExp(`\\b(${MONTH_RE})\\s+(\\d{4})\\b`, 'i'));
  if (m) return `${m[2]}-${month(m[1])}`;
  m = text.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : '';
}

/**
 * The whole verified base, oldest first, with what a writer needs to weigh a
 * fact: its extract, its date, who says it and what kind of source that is.
 * `extractChars = 0` leaves the extracts out, for models with a small window.
 */
export function renderDossier(facts: Fact[], sources: SourceMeta[], extractChars = 320): string {
  const byRef = new Map(sources.map(s => [s.srcRef, s]));
  const rows = facts.map(f => ({ f, date: eventDate(f.fait) }));
  const dated = rows.filter(r => r.date).sort((a, b) => a.date.localeCompare(b.date));
  const undated = rows.filter(r => !r.date).sort((a, b) => a.f.srcRef.localeCompare(b.f.srcRef));
  const line = ({ f }: { f: Fact }) => {
    const extract = f.extract.replace(/\s+/g, ' ').trim();
    if (!extractChars) return `[${f.id}] ${f.fait} (source ${f.srcRef})`;
    return `[${f.id}] ${f.fait}\n    source ${f.srcRef} | extract: "${extract.slice(0, extractChars)}${extract.length > extractChars ? '...' : ''}"`;
  };
  const used = [...new Set(facts.map(f => f.srcRef))].sort();
  const sourceLines = used.map(ref => {
    const s = byRef.get(ref);
    return s ? `source ${ref}: ${s.title} | ${s.publisher || 'publisher unknown'} | ${s.type || 'type unknown'} | ${s.date || 'date unknown'}${s.replication ? ` | CAUTION, ${s.replication}` : ''}${s.arithmetic ? ` | CAUTION, numbers to check: ${s.arithmetic}` : ''}` : `source ${ref}: unknown`;
  });
  return [
    'SOURCES', ...sourceLines, '',
    'DATED FACTS, OLDEST FIRST', ...dated.map(line), '',
    'UNDATED FACTS', ...undated.map(line),
  ].join('\n');
}

export function nextFactId(facts: Fact[]): number {
  return Math.max(0, ...facts.map(f => Number(f.id.replace(/\D/g, '')) || 0)) + 1;
}
