const MONTH = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;
export const longDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const digits = (text: string) => (text.replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) ?? []);

/** Numbers and months of a sentence that its evidence does not contain. */
export function strayNumbers(sentence: string, evidence: string): string[] {
  const known = new Set(digits(evidence));
  // "May" is also a verb: only a month next to a number counts.
  const months = (t: string) => (t.match(MONTH) ?? []).map(m => m.toLowerCase());
  const knownMonths = new Set(months(evidence));
  const dated = sentence.match(/(?:\d+\s+[A-Z][a-z]+|[A-Z][a-z]+\s+\d+)/g)?.flatMap(months) ?? [];
  return [...digits(sentence).filter(n => !known.has(n)), ...dated.filter(m => !knownMonths.has(m))];
}
