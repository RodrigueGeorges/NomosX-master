import { deterministicEntityCheck, sliceExtractPieces } from '../fact-verifier';
import { nextFactId } from './dossier';
import { keywords } from './keywords';
import { replicationNote, replicationsLocally } from './replications';
import { classifySource, isPrimary } from './source-class';
import { statIssues } from './stats-check';
import { strayNumbers } from './numbers';
import { WriterStopError, type RunStore } from './run-store';
import type { Fact, ResearchResult, SourceMeta, Weakness, WeaknessResearch, WebPage, WriterDeps, WriterInput } from './types';

/** One from our index, four kinds of free sources, two from the web. */
const PAGES_PER_WEAKNESS = 7;
const STORED_PER_WEAKNESS = 2;
const FACTS_PER_PAGE = 4;
const MIN_PAGE_CHARS = 600;
const WINDOW_CHARS = 9000;

/** Hosts whose licence forbids commercial reuse. */
const EXCLUDED_HOSTS = ['core.ac.uk', 'overton.io', 'semanticscholar.org', 'bis.org'];

const EXTRACT_SYSTEM = `You extract facts from one document to test one objection.
Return at most ${FACTS_PER_PAGE} facts that bear directly on the objection, whether they confirm it or refute it.
Each fact is ONE event, number, date, decision or statement, in one self-contained English sentence:
name every actor, give the date when the document gives it, and say who made a statement.
"extract" is copied character for character from the document. No ellipsis, no paraphrase.
Do not harden or soften what the document says. If nothing bears on the objection, return an empty list.
Return JSON only: {"facts":[{"fait":"","extract":""}]}`;

export function isExcluded(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return EXCLUDED_HOSTS.some(h => host === h || host.endsWith(`.${h}`));
  } catch { return true; }
}

/** Rare words say more than common ones: weight by how few documents use them. */
export function rarity(terms: string[], documents: string[]): Map<string, number> {
  const low = documents.map(d => d.toLowerCase());
  return new Map(terms.map(t => [t, Math.log(1 + (low.length + 1) / (1 + low.filter(d => d.includes(t)).length))]));
}

/** The passage that best matches the objection. Score: weighted share of the terms it contains, 0 to 1, plus a small bonus for repetition. */
export function bestWindow(text: string, terms: string[], size = WINDOW_CHARS, weights?: Map<string, number>): { text: string; score: number } {
  const weight = (t: string) => weights?.get(t) ?? 1;
  const total = terms.reduce((n, t) => n + weight(t), 0);
  if (!total) return { text: text.slice(0, size), score: 0 };
  let best = { text: text.slice(0, size), score: -1 };
  for (let i = 0; ; i += Math.floor(size / 2)) {
    const piece = text.slice(i, i + size);
    const low = piece.toLowerCase();
    const score = terms.reduce((n, t) => {
      const count = low.split(t).length - 1;
      return n + (count ? weight(t) * (1 + 0.02 * Math.min(5, count)) : 0);
    }, 0) / total;
    if (score > best.score) best = { text: piece, score };
    if (i + size >= text.length) return best;
  }
}

function readFor(
  store: RunStore, deps: WriterDeps, weakness: Weakness, source: SourceMeta, passage: string,
  startId: number, rejected: ResearchResult['rejected'],
): Promise<Fact[]> {
  return readPassage(store, deps, EXTRACT_SYSTEM, `OBJECTION: ${weakness.problem}\nLOOKING FOR: ${weakness.query}`, FACTS_PER_PAGE, source, passage, startId, rejected);
}

/** One passage to verified facts: exact extract, names and numbers, MiniCheck. The only door into the dossier. */
export async function readPassage(
  store: RunStore, deps: WriterDeps, system: string, purpose: string, limit: number,
  source: SourceMeta, passage: string, startId: number, rejected: ResearchResult['rejected'],
): Promise<Fact[]> {
  const user = `${purpose}\n\nDOCUMENT: ${source.title}${source.date ? ` (${source.date})` : ''}\n${passage}`;
  const data = await store.askData<{ facts: Array<{ fait: string; extract: string }> }>(
    { step: `read:${source.srcRef}`, role: 'reader', system, user, maxTokens: 2500, json: true },
    d => (Array.isArray(d.facts) ? null : '"facts" must be a list'));
  const kept: Fact[] = [];
  const context = [source.title, source.publisher, source.date].filter(Boolean).join(', ');
  for (const f of data.facts.slice(0, limit)) {
    if (!f.fait || !f.extract) continue;
    // Control (a): the extract exists in the document.
    const pieces = sliceExtractPieces(f.extract, passage);
    if (!pieces) { rejected.push({ fait: f.fait, reason: 'extract_not_in_source' }); continue; }
    const extract = pieces.join(' ').replace(/\s+/g, ' ').trim();
    // Control (b): names, numbers and dates are in the extract or its context.
    const entities = deterministicEntityCheck(f.fait, extract, context);
    const missing = [...new Set([...entities.missing, ...strayNumbers(f.fait, `${extract} ${context}`)])];
    if (missing.length) { rejected.push({ fait: f.fait, reason: `entity_missing: ${missing.join(', ')}` }); continue; }
    // Control (c): MiniCheck, one pass, one extract.
    const verdict = await deps.minicheck(f.fait, `${context} ${extract}`.slice(0, 1400));
    if (!verdict) throw new WriterStopError('MiniCheck unavailable during research');
    if (!verdict.supported) { rejected.push({ fait: f.fait, reason: `minicheck: ${verdict.detail}` }); continue; }
    kept.push({ id: `F${startId + kept.length}`, fait: f.fait, extract, srcRef: source.srcRef, context });
  }
  return kept;
}

export const asSource = (page: WebPage, n: number): SourceMeta => ({
  srcRef: `W${n}`, title: page.title, type: page.type ?? classifySource(page.url), publisher: page.publisher || hostOf(page.url),
  date: page.date, url: page.url, text: page.text, ...integrity(page),
});
/** Research papers only: what is known against the finding. Nothing is removed on that ground. */
export function integrity(page: WebPage): Pick<SourceMeta, 'replication' | 'arithmetic'> {
  const doi = page.url.match(/^https?:\/\/(?:dx\.)?doi\.org\/(.+)$/)?.[1];
  const replication = doi ? replicationNote(replicationsLocally(doi) ?? undefined) : undefined;
  const arithmetic = /^(academic|preprint)/.test(page.type ?? '') ? statIssues(page.text).slice(0, 3).join(' ; ') : '';
  return { ...(replication && { replication }), ...(arithmetic && { arithmetic }) };
}
const hostOf = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

/**
 * One round, no loop. For each weakness: the sources already stored first (the
 * answer is often in a document we own and did not read closely), then the web.
 */
export async function researchWeaknesses(
  store: RunStore, deps: WriterDeps, input: WriterInput, weaknesses: Weakness[],
): Promise<ResearchResult> {
  return store.step('3-research', { weaknesses, facts: input.facts.map(f => f.id), v: 3 }, async () => {
    const facts: Fact[] = [];
    const sources: SourceMeta[] = [];
    const rejected: ResearchResult['rejected'] = [];
    const items: WeaknessResearch[] = [];
    const known = new Set(input.sources.map(s => s.url).filter(Boolean));
    const said = new Set(input.facts.map(f => keywords(f.fait).join(' ')));
    // Drop what the dossier already says, then renumber without a gap.
    const fresh = (found: Fact[]) => found
      .filter(f => { const k = keywords(f.fait).join(' '); return !said.has(k) && said.add(k); })
      .map((f, i) => ({ ...f, id: `F${nextId + i}` }));
    let nextId = nextFactId(input.facts);
    let nextWeb = Math.max(0, ...input.sources.map(s => Number(s.srcRef.match(/^W(\d+)$/)?.[1] ?? 0))) + 1;

    for (const weakness of weaknesses) {
      const item: WeaknessResearch = { weakness, newFactIds: [], pages: [] };
      const take = (found: Fact[]) => {
        facts.push(...found);
        nextId += found.length;
        item.newFactIds.push(...found.map(f => f.id));
      };

      // The query alone: a long objection drags in words every document contains.
      const terms = keywords(weakness.query);
      const stored = input.sources.filter(s => (s.text ?? '').length >= MIN_PAGE_CHARS);
      const weights = rarity(terms, stored.map(s => s.text!));
      const own = stored
        .map(s => ({ s, w: bestWindow(s.text!, terms, WINDOW_CHARS, weights) }))
        .sort((a, b) => b.w.score - a.w.score).filter(o => o.w.score > 0.25).slice(0, STORED_PER_WEAKNESS);
      for (const { s, w } of own) {
        const found = fresh(await readFor(store, deps, weakness, s, w.text, nextId, rejected));
        take(found);
        item.pages.push({ title: s.title, url: s.url ?? s.srcRef, status: found.length ? 'read' : 'no_fact' });
      }

      let read = 0;
      const pages = await deps.search(weakness.query);
      // Looking for the text behind a press claim: official pages first.
      if (weakness.kind === 'WEAK_SOURCE') pages.sort((a, b) => Number(isPrimary(b.type ?? classifySource(b.url))) - Number(isPrimary(a.type ?? classifySource(a.url))));
      for (const page of pages) {
        if (read >= PAGES_PER_WEAKNESS) break;
        if (known.has(page.url)) continue;
        if (isExcluded(page.url)) { item.pages.push({ title: page.title, url: page.url, status: 'excluded' }); continue; }
        // No fetching around a refusal: what the provider returns is what we read.
        if (page.text.length < MIN_PAGE_CHARS) { item.pages.push({ title: page.title, url: page.url, status: 'too_short' }); continue; }
        read++;
        known.add(page.url);
        const source = asSource(page, nextWeb);
        const found = fresh(await readFor(store, deps, weakness, source, bestWindow(page.text, terms).text, nextId, rejected));
        if (found.length) { sources.push(source); nextWeb++; take(found); }
        item.pages.push({ title: page.title, url: page.url, status: found.length ? 'read' : 'no_fact' });
      }
      deps.log(`[writer-v2] ${weakness.kind} "${weakness.query}": ${item.newFactIds.length} new facts, ${item.pages.length} pages`);
      items.push(item);
    }
    return { items, facts, sources, rejected };
  });
}
