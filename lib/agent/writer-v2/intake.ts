import { WriterStopError, type RunStore } from './run-store';
import { keywords } from './keywords';
import { asSource, bestWindow, isExcluded, readPassage } from './research';
import { classifySource, isPrimary } from './source-class';
import type { Fact, ResearchResult, SourceMeta, WebPage, WriterDeps, WriterInput } from './types';

/** From a bare question to a verified dossier. No list prepared by hand. */
export const MIN_FACTS = 40;
export const MIN_SOURCES = 8;
const MAX_FACTS = 90;
const MAX_SOURCES = 18;
const PAGES_PER_QUERY = 4;
const FACTS_PER_PASSAGE = 6;
const PASSAGES_PER_PAGE = 2;
const WINDOW = 9000;
const MIN_PAGE_CHARS = 600;

const QUERY_SYSTEM = `You prepare the documentary search for a prospective note. You do not answer the question.
Write ten web queries of 3 to 8 words that together would let someone answer it. Name the actors. Cover:
- the official texts and decisions (treaty, law, communique): two queries
- data over time, polls or statistics: two queries
- research institutes that disagree with each other: two queries
- the last 90 days before TODAY: two queries
- the history before the current phase: one query
- the strongest reason the obvious answer is wrong: one query
Return JSON only: {"queries":["",""]}`;

const READ_SYSTEM = `You extract facts from one document to document a question.
Return at most ${FACTS_PER_PASSAGE} facts that help answer the question, including those that complicate the obvious answer.
Each fact is ONE event, number, date, decision or statement, in one self-contained English sentence:
name every actor, give the date when the document gives it, and say who made a statement or a judgement.
Skip background everybody knows, menus, other news and anything off the question.
"extract" is copied character for character from the document. No ellipsis, no paraphrase.
Do not harden or soften what the document says. If nothing helps, return an empty list.
Return JSON only: {"facts":[{"fait":"","extract":""}]}`;

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export async function buildDossier(store: RunStore, deps: WriterDeps, question: string, today: string): Promise<WriterInput & { rejected: ResearchResult['rejected']; queries: string[] }> {
  const user = `QUESTION: ${question}\nTODAY: ${today}`;
  const { queries } = await store.step('0a-queries', { QUERY_SYSTEM, user }, () =>
    store.askData<{ queries: string[] }>({ step: 'queries', role: 'reader', system: QUERY_SYSTEM, user, maxTokens: 1200, json: true },
      d => (Array.isArray(d.queries) && d.queries.filter((q: unknown) => typeof q === 'string' && q.trim()).length >= 6 ? null : 'at least six queries are required')));

  const pages = await store.step('0b-pages', { queries }, async () => {
    const seen = new Set<string>();
    const perQuery: WebPage[][] = [];
    for (const query of queries.slice(0, 10)) {
      const usable = (await deps.search(query)).filter(p => p.text.length >= MIN_PAGE_CHARS && !isExcluded(p.url) && !seen.has(p.url));
      usable.sort((a, b) => Number(isPrimary(b.type ?? classifySource(b.url))) - Number(isPrimary(a.type ?? classifySource(a.url))));
      const kept = usable.slice(0, PAGES_PER_QUERY);
      kept.forEach(p => seen.add(p.url));
      perQuery.push(kept);
    }
    // Best page of every query first, so that no angle is crowded out.
    const out: WebPage[] = [];
    for (let rank = 0; rank < PAGES_PER_QUERY; rank++) for (const list of perQuery) if (list[rank]) out.push(list[rank]);
    return out.slice(0, MAX_SOURCES);
  });

  const read = await store.step('0c-facts', { question, pages, v: 1 }, async () => {
    const facts: Fact[] = [];
    const sources: SourceMeta[] = [];
    const rejected: ResearchResult['rejected'] = [];
    const known = new Set<string>();
    const terms = keywords(`${question} ${queries.join(' ')}`);
    for (const page of pages) {
      if (facts.length >= MAX_FACTS) break;
      const source = asSource(page, sources.length + 1);
      const first = bestWindow(page.text, terms, WINDOW).text;
      const rest = page.text.replace(first, ' ');
      const passages = [first, ...(rest.trim().length >= MIN_PAGE_CHARS ? [bestWindow(rest, terms, WINDOW).text] : [])].slice(0, PASSAGES_PER_PAGE);
      let kept = 0;
      for (const passage of passages) {
        const found = await readPassage(store, deps, READ_SYSTEM, `QUESTION: ${question}`, FACTS_PER_PASSAGE, source, passage, facts.length + 1, rejected);
        for (const f of found) {
          if (known.has(norm(f.fait)) || facts.length >= MAX_FACTS) continue;
          known.add(norm(f.fait));
          facts.push({ ...f, id: `F${facts.length + 1}` });
          kept++;
        }
      }
      if (kept) sources.push(source);
      deps.log(`[writer-v2] ${source.type} "${page.title.slice(0, 60)}": ${kept} facts (${facts.length} in all)`);
    }
    return { facts, sources, rejected };
  });

  if (read.facts.length < MIN_FACTS || read.sources.length < MIN_SOURCES) {
    throw new WriterStopError(`dossier too thin: ${read.facts.length} facts and ${read.sources.length} sources, ${MIN_FACTS} and ${MIN_SOURCES} are required`);
  }
  if (!read.sources.some(s => isPrimary(s.type))) throw new WriterStopError('dossier has no official or institutional source');
  return { question, today, ...read, queries };
}
