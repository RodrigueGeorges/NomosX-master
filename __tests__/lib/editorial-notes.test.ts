import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { EDITORIAL_NOTES, editorialInquiry, editorialVerdict, withEditorialNotes } from '@/lib/editorial-notes';

/** SHA-256 of each audited text. A changed text must be audited again. */
const AUDITED: Record<string, string> = {
  'riyadh-security-without-israel': '427a44275adc2ee02e707cdaa27ef29b2217fba7cfa951115f0edf3ea6ce98ce',
};
const letters = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');

describe('editorial notes', () => {
  it.each(EDITORIAL_NOTES)('$slug shows the audited text, word for word', note => {
    const md = readFileSync(`content/notes/${note.slug}.md`, 'utf8');
    expect(createHash('sha256').update(md).digest('hex')).toBe(AUDITED[note.slug]);
    const shown = note.title + note.html.replace(/<p><em>Editorial note published[\s\S]*$/, '').replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    // The page numbers its ordered lists by itself; the sources keep their written number.
    const [body, sources] = md.replace(/^\|---.*$/gm, '').split('## Sources');
    expect(letters(shown)).toBe(letters(`${body.replace(/^\d+\. /gm, '')} Sources ${sources}`));
    expect((note.html.match(/id="src-/g) ?? []).length).toBe(note.sources);
  });
  it('joins the lists latest first and features the newest', () => {
    const later = { id: 'db', title: 'x', summary: '', type: 'ARTICLE', publishedAt: '2031-01-01T00:00:00.000Z', readTime: 1, sources: 1, topics: [] };
    expect(withEditorialNotes([later], 5).map(b => b.id)).toEqual(['db', 'riyadh-security-without-israel']);
    expect(editorialVerdict('db')).toBeNull();
    expect(editorialInquiry('unknown')).toBeNull();
    expect(editorialInquiry('riyadh-security-without-israel')?.desk).toBeNull();
  });
});

describe('publication page', () => {
  it('never pulls the database client into the browser', () => {
    const root = process.cwd();
    const find = (from: string, spec: string): string | undefined => {
      const base = spec.startsWith('@/') ? join(root, spec.slice(2)) : spec.startsWith('.') ? join(dirname(from), spec) : undefined;
      return base && ['', '.ts', '.tsx', '/index.ts', '/index.tsx'].map(e => base + e).find(p => existsSync(p) && statSync(p).isFile());
    };
    const seen = new Set<string>();
    const walk = (file: string): void => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const m of readFileSync(file, 'utf8').matchAll(/^(?:import|export)\s+(?!type\b)[^;]*?from\s+['"]([^'"]+)['"]/gm)) {
        const next = find(file, m[1]);
        if (next) walk(next);
      }
    };
    walk(join(root, 'components/inquiry/InquiryClient.tsx'));
    expect([...seen].filter(f => f === join(root, 'lib/db.ts'))).toEqual([]);
    expect(seen.size).toBeGreaterThan(20);
  });
});
