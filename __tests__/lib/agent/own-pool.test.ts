import { keepWork, partitionsSince, DEFAULT_FIELDS, workLimit } from '../../../scripts/index/ingest-openalex-snapshot';
import { parseEcbCsv, ecbSourceId } from '../../../scripts/index/ingest-ecb-speeches';
import { mapSnippet, flattenCitations, classifyCitationStance } from '@/lib/providers/s2-passages';
import { computeProviderValue } from '@/lib/agent/provider-value';
import ccByWork from '../../fixtures/index/openalex-W373774357.json';

const work = (o: any = {}) => ({
  title: 'Sovereign debt', abstract_inverted_index: { a: [0] }, type: 'article', publication_year: 2018, primary_location: { license: 'cc-by' },
  primary_topic: { field: { display_name: 'Economics, Econometrics and Finance' } }, cited_by_count: 10, ...o,
});
const opts = { fields: DEFAULT_FIELDS, minYear: 2010 };

describe('OpenAlex snapshot scope filter', () => {
  it('does not filter on the full-text licence: snapshot metadata is CC0, full text is never stored', () => {
    // primary_location.license governs the landing-page full text. The ingest
    // keeps only CC0 snapshot metadata (title/abstract/topics) and records the
    // licence in `raw` for audit — so the licence value must not affect scope.
    expect(keepWork(ccByWork, opts)).toBe(true);
    for (const license of [undefined, 'other-oa', 'cc-by-nc']) {
      expect(keepWork(work({ primary_location: { is_oa: true, license } }), opts)).toBe(true);
    }
    expect(keepWork(work({ primary_location: null }), opts)).toBe(true);
  });
  it('rejects malformed write caps instead of silently running an unbounded ingest', () => {
    for (const value of ['', '-1', 'NaN', '1.5', 'Infinity']) {
      expect(() => workLimit(['--max-works', value])).toThrow();
    }
    expect(workLimit(['--max-works', '2000000'])).toBe(2000000);
  });
  it('keeps in-scope cited work, drops out-of-scope / no-abstract / retracted / old', () => {
    expect(keepWork(work(), opts)).toBe(true);
    expect(keepWork(work({ primary_topic: { field: { display_name: 'Physics and Astronomy' } } }), opts)).toBe(false);
    expect(keepWork(work({ abstract_inverted_index: null }), opts)).toBe(false);
    expect(keepWork(work({ is_retracted: true }), opts)).toBe(false);
    expect(keepWork(work({ publication_year: 2005 }), opts)).toBe(false);
    expect(keepWork(work({ type: 'dataset' }), opts)).toBe(false);
  });
  it('reports pass without citations; old uncited articles do not; medicine needs more signal', () => {
    expect(keepWork(work({ type: 'report', cited_by_count: 0 }), opts)).toBe(true);
    expect(keepWork(work({ cited_by_count: 0 }), opts)).toBe(false);
    expect(keepWork(work({ primary_topic: { field: { display_name: 'Medicine' } }, cited_by_count: 10 }), opts)).toBe(false);
  });
  it('selects only partitions on or after --since, rewritten to the public HTTPS bucket', () => {
    const m = { files: [{ url: 's3://openalex/data/jsonl/works/updated_date=2025-12-01/part_0.gz' }, { url: 's3://openalex/data/jsonl/works/updated_date=2026-06-24/part_0.gz' }] };
    expect(partitionsSince(m, '2026-01-01')).toEqual(['https://openalex.s3.amazonaws.com/data/jsonl/works/updated_date=2026-06-24/part_0.gz']);
  });
});

describe('ECB speeches parser', () => {
  it('parses pipe CSV, rejoins delimiter inside contents, stable ids', () => {
    const rows = parseEcbCsv('﻿date|speakers|title|subtitle|contents\n2026-03-01|Christine Lagarde|Inflation outlook|Speech|Rates | wages\nbad|x|y|z|w\n');
    expect(rows).toHaveLength(1);
    expect(rows[0].contents).toBe('Rates | wages');
    expect(ecbSourceId('2026-03-01', 'Inflation outlook')).toBe(ecbSourceId('2026-03-01', 'Inflation outlook'));
  });
});

describe('Semantic Scholar passages + citation stance', () => {
  it('maps a snippet to a source whose abstract is the passage with its section', () => {
    const h = mapSnippet({ score: 0.7, snippet: { text: 'Debt above 90% lowers growth.', snippetKind: 'body', section: 'Results' }, paper: { corpusId: 42, title: 'Debt and growth', year: 2010, externalIds: { DOI: '10.1/d' }, authors: [{ name: 'R' }] } });
    expect(h?.id).toBe('s2:corpus:42');
    expect(h?.abstract).toBe('[Results] Debt above 90% lowers growth.');
    expect(mapSnippet({ snippet: { text: '' }, paper: { corpusId: 1, title: 't' } })).toBeNull();
  });
  it('flattens citing contexts and classifies stance with confident NLI only', async () => {
    const ctx = flattenCitations({ data: [{ isInfluential: true, intents: ['result'], citingPaper: { paperId: 'p1', title: 'Replication', year: 2013 }, contexts: ['We fail to replicate the 90% debt threshold reported by the authors.', 'short'] }, { citingPaper: { paperId: 'p2', title: 'Survey' }, contexts: ['Consistent with the authors, high debt is associated with lower growth.'] }] });
    expect(ctx).toHaveLength(2);
    const nli = async (_c: string, t: string) => t.includes('fail') ? { verdict: 'contradiction', confidence: 0.8 } : { verdict: 'entailment', confidence: 0.55 };
    const out = await classifyCitationStance('Debt above 90% lowers growth', ctx, nli);
    expect(out[0]).toMatchObject({ citingId: 'p1', stance: 'contradicts' });
    expect(out[1].stance).toBe('neutral'); // 0.55 < 0.6
  });
});

describe('provider value', () => {
  it('counts distinct sources per provider in published vs all notes', () => {
    const rows = computeProviderValue(
      [{ status: 'PUBLISHED', sourceIds: ['a', 'b', 'a'] }, { status: 'HELD', sourceIds: ['c'] }],
      new Map([['a', 'openalex'], ['b', 'nomosx-index'], ['c', 'tavily']]),
    );
    expect(rows.find(r => r.provider === 'tavily')).toMatchObject({ retained: 1, published: 0 });
    expect(rows.find(r => r.provider === 'openalex')).toMatchObject({ published: 1, share: 0.5 });
  });
});
