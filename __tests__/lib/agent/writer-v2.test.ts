/** @jest-environment node */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const mockProvider = jest.fn();
jest.mock('@/lib/http-client', () => ({ ...jest.requireActual('@/lib/http-client'), fetchFromProvider: (...a: unknown[]) => mockProvider(...a) }));
import { runWriterV2, type LlmCall, type WriterDeps, type WriterInput } from '@/lib/agent/writer-v2';
import { eventDate, renderDossier } from '@/lib/agent/writer-v2/dossier';
import { countWords, longestSharedRun, normalizeTags, parseBlocks, renderBlocks, sentencesOf, tagsOf } from '@/lib/agent/writer-v2/markdown';
import { validatePlan, wholePercents } from '@/lib/agent/writer-v2/plan';
import { isRetracted, searchCorpus } from '@/lib/agent/writer-v2/corpus';
import { disallowed, isBlockPage, openPage, pageText, readPage } from '@/lib/agent/writer-v2/page-reader';
import { classifySource, isPrimary } from '@/lib/agent/writer-v2/source-class';
import { strayNumbers } from '@/lib/agent/writer-v2/numbers';
import { assemble } from '@/lib/agent/writer-v2/assemble';
import { withoutOpeningWord } from '@/lib/agent/writer-v2/verify';
import { matchScore, OPEN_SOURCES, reusable, searchOpenSources, shortQuery } from '@/lib/agent/writer-v2/open-sources';
import { replicationIndex, replicationNote } from '@/lib/agent/writer-v2/replications';
import { pValue, statIssues } from '@/lib/agent/writer-v2/stats-check';
import { parseCsv, retractedDois } from '@/lib/agent/writer-v2/retractions';
import { bestWindow, isExcluded } from '@/lib/agent/writer-v2/research';
import { lastJson } from '@/lib/agent/writer-v2/run-store';
import { fromLegacy } from '@/lib/agent/writer-v2/legacy-input';

import { pool, validateVote } from '@/lib/agent/writer-v2/forecast';
import { judgeNote, type JudgeDeps } from '@/lib/agent/writer-v2/judge';
import { incompleteAnswer, RunStore } from '@/lib/agent/writer-v2/run-store';
import { invertedIndexToText, isWordListAbstract } from '@/lib/text';
import { pickSubjects } from '@/lib/agent/writer-v2/radar';

// ── An invented subject: nothing here exists ──
const FACTS: Array<[string, string, string]> = [
  ['F1', 'Norland closed the Vesper Strait to tankers on 3 March 2031.', 'On 3 March 2031 the government of Norland shut the Vesper Strait to all tankers.'],
  ['F2', 'Sudmark signed a power cable agreement with Ostia on 9 May 2031.', 'Sudmark and Ostia signed an agreement for a power cable on 9 May 2031.'],
  ['F3', 'Sudmark imported 62% of its electricity from Norland in 2030.', 'In 2030 some 62% of electricity consumed in Sudmark was imported from Norland.'],
  ['F4', 'The Ostia cable is planned to carry 900 megawatts.', 'Plans foresee a capacity of 900 megawatts for the cable.'],
  ['F5', 'Norland offered Sudmark a price cut in June 2031.', 'In June 2031 Norland proposed lower prices to Sudmark.'],
  ['F6', 'The Harbour Institute said Sudmark sees more risk than benefit in Norland contracts.', 'Sudmark now perceives more risk than benefit in contracts with Norland, the Harbour Institute argues.'],
  ['F7', 'Sudmark has not signed the Norland price offer.', 'The offer from Norland has not been signed by Sudmark.'],
  ['F8', 'Ostia approved the cable budget in July 2031.', 'The parliament of Ostia approved the budget for the cable in July 2031.'],
];
const OWN_TEXT = `${'Background on regional power markets and tariffs. '.repeat(20)}In 2027 some 81% of electricity in Sudmark came from Norland. ${'More background on grids. '.repeat(20)}`;
const WEB_TEXT = `${'Regional energy news and analysis for readers. '.repeat(20)}Sudmark and Ostia first signed a cable protocol on 12 October 2029. ${'Other news follows here. '.repeat(20)}`;

const input = (): WriterInput => ({
  question: 'Will Sudmark renew its power contract with Norland?',
  today: '2031-09-01',
  facts: FACTS.map(([id, fait, extract]) => ({ id, fait, extract, srcRef: '1', context: 'Harbour Review, 2031' })),
  sources: [{ srcRef: '1', title: 'Harbour Review', type: 'institute', publisher: 'Harbour Institute', date: '2031', url: 'https://example.org/review', text: OWN_TEXT }],
});

const thesis = (claim: string) => ({ claim, why: 'Dependence became a risk.', for: ['F1', 'F2', 'F3', 'F6'], against: ['F5'], by: '2032-12-31', breaksIf: 'A signed renewal.' });
const PLAN = {
  thesis: 'Sudmark will not renew the Norland contract by 31 December 2032.',
  whatChanged: 'The cable plan is older than the closure.',
  steps: [
    { claim: 'Sudmark depended on Norland.', factIds: ['F3'] }, { claim: 'The closure showed the risk.', factIds: ['F1'] },
    { claim: 'A cable plan already existed.', factIds: ['F10'] }, { claim: 'It was signed after the closure.', factIds: ['F2'] },
    { claim: 'Money followed.', factIds: ['F8'] }, { claim: 'So the old contract loses value.', factIds: [] },
  ],
  weakestStep: 5, objection: 'Norland offers lower prices.', answer: 'The offer is still unsigned.', unresolved: ['The cable cost is unknown.'],
  horizon: '2032-12-31',
  scenarios: [
    { name: 'No renewal', description: 'The contract lapses.', thesisHolds: true },
    { name: 'Renewal', description: 'A new contract is signed.', thesisHolds: false },
    { name: 'Short bridge', description: 'A stopgap deal is signed.', thesisHolds: false },
  ],
  tests: [
    { question: 'Has Sudmark signed the offer?', by: '2032-03-31' }, { question: 'Has cable laying begun?', by: '2032-03-31' },
    { question: 'Has the strait reopened?', by: '2032-03-31' }, { question: 'Has Ostia cut the budget?', by: '2032-03-31' },
  ],
};
const DRAFT = `# Sudmark Is Buying Its Way Out of Norland

## The answer

Sudmark will not renew the Norland contract by 31 December 2032. We put this at 71%. Dependence turned into a danger, and an exit exists.

## The closure changed the price of dependence

In 2030 Norland supplied 62% of the power used in Sudmark [F3]. Then Norland shut the Vesper Strait to tankers on 3 March 2031 [F1]. The exit was not improvised: Sudmark and Ostia had a cable protocol as early as 12 October 2029 [F10].

The two countries turned it into an agreement on 9 May 2031 [F2]. Ostia's parliament voted the money in July 2031 [F8].

## The case against our view

Norland proposed a price cut in June 2031 [F5]. Sudmark has left it unsigned [F7]. Cheap power is tempting, but it does not remove the danger.

## Who wants what

| Actor | Wants | Lever | Constraint |
|---|---|---|---|
| Sudmark | Safe power | Its signature | Cost of the cable |

## Scenarios

{{SCENARIOS}}

1. Has Sudmark signed the offer by 31 March 2032?
2. Has cable laying begun by 31 March 2032?

## Limits

- The cost of the cable is unknown.`;

/** Average 71/17/12, ranges 50-85, 10-35, 5-15. */
const VOTES: Record<string, number[]> = { writer: [85, 10, 5], critic: [78, 6, 16], forecaster: [50, 35, 15] };

interface Overrides {
  draft?: string;
  minicheck?: WriterDeps['minicheck'];
  family?: WriterDeps['family'];
  onCall?: (c: LlmCall) => string | undefined;
  replyFamily?: string;
  costPerCall?: number;
}

function fakeDeps(o: Overrides = {}) {
  const calls: LlmCall[] = [];
  const family: WriterDeps['family'] = o.family ?? (role => (role === 'checker' ? 'kimi' : role === 'critic' ? 'nemotron' : role === 'forecaster' ? 'qwen' : 'glm'));
  const answer = (c: LlmCall): string => {
    const forced = o.onCall?.(c);
    if (forced !== undefined) return forced;
    if (c.step === 'theses') return `Thinking...\n\`\`\`json\n${JSON.stringify({ candidates: [thesis('No renewal by 2032.'), thesis('Renewal by 2032.'), thesis('A bridge deal by 2032.')], chosen: 0, reason: 'Best supported.', leastSure: 'The price offer.' })}\n\`\`\``;
    if (c.step === 'critic') return `\`\`\`json\n${JSON.stringify({ weaknesses: [
      { kind: 'MISSING_MEASURE', problem: 'How dependent was Sudmark on Norland electricity before?', query: 'Sudmark electricity Norland share', factIds: ['F3'], fromMemory: false },
      { kind: 'ANTECEDENT', problem: 'The Ostia cable may predate the closure.', query: 'Sudmark Ostia cable protocol first', factIds: ['F2'], fromMemory: true },
    ] })}\n\`\`\``;
    if (c.step.startsWith('read:')) {
      if (c.user.includes('12 October 2029')) return JSON.stringify({ facts: [
        { fait: 'Sudmark and Ostia first signed a cable protocol on 12 October 2029.', extract: 'Sudmark and Ostia first signed a cable protocol on 12 October 2029.' },
        { fait: 'Sudmark regrets the protocol.', extract: 'Sudmark deeply regrets the protocol it signed.' },
      ] });
      if (c.user.includes('81%')) return JSON.stringify({ facts: c.user.includes('How dependent') ? [{ fait: 'In 2027 81% of electricity in Sudmark came from Norland.', extract: 'In 2027 some 81% of electricity in Sudmark came from Norland.' }] : [] });
      return '{"facts":[]}';
    }
    if (c.step === 'plan') return `\`\`\`json\n${JSON.stringify(PLAN)}\n\`\`\``;
    if (c.step.startsWith('forecast:')) return JSON.stringify({ baseRate: 'Contracts closed by war rarely resume.', probabilities: VOTES[c.step.slice(9)], reason: 'x', wouldChange: 'y' });
    if (c.step === 'draft') return o.draft ?? DRAFT;
    if (c.step === 'sense' || c.step === 'analysis') return (c.user.match(/### PAIR \d+/g) ?? []).map(p => `${p.slice(4)}: YES`).join('\n');
    if (c.step.startsWith('repair:')) return 'Sudmark has left it unsigned [F7].';
    if (c.step === 'final-read') return '{"edits":[]}';
    throw new Error(`unexpected step ${c.step}`);
  };
  const deps: WriterDeps = {
    family,
    log: l => { if (process.env.W2LOG) console.log(l); },
    llm: async c => { calls.push(c); return { content: answer(c), family: o.replyFamily ?? family(c.role), model: 'recorded', costUsd: o.costPerCall ?? 0 }; },
    search: async q => (q.includes('protocol') ? [
      { title: 'Paywalled', url: 'https://closed.example/a', text: 'Subscribe.' },
      { title: 'Licence', url: 'https://core.ac.uk/x', text: WEB_TEXT },
      { title: 'Cable history', url: 'https://news.example/cable', text: WEB_TEXT, date: '2029-10-13', publisher: 'News Example' },
    ] : []),
    minicheck: o.minicheck ?? (async () => ({ supported: true, detail: 'supported 0.9' })),
  };
  return { deps, calls };
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'writer-v2-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('writer v2, whole run on recorded answers', () => {
  it('attacks the thesis, completes the dossier and produces a sourced note', async () => {
    const { deps, calls } = fakeDeps();
    const run = await runWriterV2(input(), deps, { dir, capUsd: 1 });
    // Found in a source we already had, then on the web.
    expect(run.research!.facts.map(f => [f.id, f.srcRef])).toEqual([['F9', '1'], ['F10', 'W1']]);
    expect(run.research!.rejected).toEqual([{ fait: 'Sudmark regrets the protocol.', reason: 'extract_not_in_source' }]);
    expect(run.research!.items[1].pages.map(p => p.status)).toEqual(expect.arrayContaining(['too_short', 'excluded', 'read']));
    const { note, dropped, sentenceMap } = run.result!;
    expect(dropped).toEqual([]);
    expect(note).not.toMatch(/\[F\d/);
    expect(note).not.toContain('{{');
    expect(note).toContain('as early as 12 October 2029 [2].');
    expect(note).toContain('| **No renewal.** The contract lapses. | 71% | 50–85% |');
    expect(note).toContain('2. News Example, *Cable history*, 2029-10-13. press. https://news.example/cable');
    expect(sentenceMap).toHaveLength(7);
    // The writer reasons freely: no JSON mode for thinking or drafting steps.
    for (const step of ['theses', 'critic', 'plan', 'draft']) expect(calls.find(c => c.step === step)!.json).toBeUndefined();
    expect(calls.find(c => c.step === 'draft')!.user).toContain('Probability of the thesis by 2032-12-31: 71%');
  });

  it('stops where asked, and resumes without paying twice', async () => {
    const first = fakeDeps({ costPerCall: 0.01 });
    const a = await runWriterV2(input(), first.deps, { dir, capUsd: 1, until: 'research' });
    expect(a.result).toBeUndefined();
    const second = fakeDeps({ costPerCall: 0.01 });
    const b = await runWriterV2(input(), second.deps, { dir, capUsd: 1, until: 'draft' });
    expect(second.calls.map(c => c.step)).toEqual(['plan', 'forecast:writer', 'forecast:critic', 'forecast:forecaster', 'draft']);
    expect(b.costUsd).toBeCloseTo(a.costUsd + 0.05);
  });

  it('never reuses a checkpoint made from other inputs', async () => {
    await runWriterV2(input(), fakeDeps().deps, { dir, capUsd: 1, until: 'research' });
    const changed = input();
    changed.facts[0].fait += ' The closure still holds.';
    const again = fakeDeps();
    await runWriterV2(changed, again.deps, { dir, capUsd: 1, until: 'research' });
    expect(again.calls.map(c => c.step)).toContain('theses');
  });
});

describe('writer v2 from a bare question', () => {
  const bare = (): WriterInput => ({ question: input().question, today: '2031-09-01', facts: [], sources: [] });
  const pageText = (n: number) => `${'Regional energy news and analysis for readers. '.repeat(20)}${Array.from({ length: 6 }, (_, k) => `In 20${10 + n} Norland sold ${100 * n + k} megawatts to Sudmark.`).join(' ')}`;
  const web = (hosts: (i: number) => string, count: number) => {
    const f = fakeDeps({ onCall: c => {
      if (c.step === 'queries') return JSON.stringify({ queries: Array.from({ length: 10 }, (_, i) => `query ${i}`) });
      if (c.step.startsWith('read:') && c.system.includes('document a question')) {
        const found = [...new Set(c.user.match(/In 20\d\d Norland sold \d+ megawatts to Sudmark\./g) ?? [])];
        return JSON.stringify({ facts: found.map(x => ({ fait: x, extract: x })) });
      }
      return undefined;
    } });
    f.deps.search = async q => { const i = Number(q.split(' ')[1]); return i < count ? [{ title: `Page ${i}`, url: hosts(i), text: pageText(i + 1) }] : []; };
    return f;
  };
  it('collects, checks and numbers its own dossier', async () => {
    const run = await runWriterV2(bare(), web(i => (i === 3 ? 'https://energy.gov.xx/doc' : `https://n${i}.example/a`), 8).deps, { dir, capUsd: 1, until: 'dossier' });
    expect(run.dossier.facts).toHaveLength(48);
    expect(new Set(run.dossier.facts.map(f => f.id)).size).toBe(48);
    expect(run.dossier.sources.filter(s => s.type === 'official document')).toHaveLength(1);
    expect(run.dossier.facts.every(f => run.dossier.sources.some(s => s.srcRef === f.srcRef))).toBe(true);
  });
  it('never gives a later source the number of an earlier one', async () => {
    const f = web(i => (i === 3 ? 'https://energy.gov.xx/doc' : `https://n${i}.example/a`), 8);
    const collect = f.deps.search;
    f.deps.search = async q => (q.includes('protocol') ? [{ title: 'Cable history', url: 'https://news.example/cable', text: WEB_TEXT }] : collect(q));
    const run = await runWriterV2(bare(), f.deps, { dir, capUsd: 1, until: 'research' });
    const refs = [...run.dossier.sources, ...run.research!.sources].map(s => s.srcRef);
    expect(run.research!.sources.map(s => s.srcRef)).toEqual(['W9']);
    expect(new Set(refs).size).toBe(refs.length);
  });
  it('stops on a thin dossier, or one made of press only', async () => {
    await expect(runWriterV2(bare(), web(i => `https://n${i}.example/a`, 5).deps, { dir, capUsd: 1 })).rejects.toThrow('too thin');
    rmSync(dir, { recursive: true, force: true });
    await expect(runWriterV2(bare(), web(i => `https://n${i}.example/a`, 8).deps, { dir, capUsd: 1 })).rejects.toThrow('no official or institutional source');
  });
  it('classifies sources by host, press by default', () => {
    expect(['https://www.state.gov/x', 'https://unsco.unmissions.org/a', 'https://www.rand.org/b', 'https://news.example/c', 'https://notgov.com', 'bad'].map(classifySource))
      .toEqual(['official document', 'official document', 'research institute', 'press', 'press', 'press']);
  });
});

describe('writer v2 fails closed', () => {
  it('stops when MiniCheck is unavailable', async () => {
    await expect(runWriterV2(input(), fakeDeps({ minicheck: async () => null }).deps, { dir, capUsd: 1 })).rejects.toThrow('MiniCheck unavailable');
  });
  it('stops when another model family answers', async () => {
    await expect(runWriterV2(input(), fakeDeps({ replyFamily: 'openai' }).deps, { dir, capUsd: 1 })).rejects.toThrow('No silent fallback');
  });
  it('stops before the call that could pass the cap, and counts a crashed run', async () => {
    await expect(runWriterV2(input(), fakeDeps({ costPerCall: 0.1 }).deps, { dir, capUsd: 0.3 })).rejects.toThrow('cap $0.30');
    const spent = readFileSync(path.join(dir, 'ledger.jsonl'), 'utf8').trim().split('\n').reduce((n, l) => n + JSON.parse(l).costUsd, 0);
    expect(spent).toBeCloseTo(0.3);
    expect(spent).toBeLessThan(0.301);
    const retry = fakeDeps({ costPerCall: 0.1 });
    await expect(runWriterV2(input(), retry.deps, { dir, capUsd: 0.3 })).rejects.toThrow('cap $0.30');
  });
  it('refuses a checker of the writer\'s family', async () => {
    await expect(runWriterV2(input(), fakeDeps({ family: () => 'kimi' }).deps, { dir, capUsd: 1 })).rejects.toThrow('critic cannot be of the writer');
  });
  it('does not take an unreadable verdict for a clean one', async () => {
    await expect(runWriterV2(input(), fakeDeps({ onCall: c => (c.step === 'sense' ? 'All fine!' : undefined) }).deps, { dir, capUsd: 1 })).rejects.toThrow('unreadable verdict');
  });
});

describe('writer v2 verification', () => {
  it('repairs the whole block, with the note in view', async () => {
    const draft = DRAFT.replace('Sudmark has left it unsigned [F7].', 'Sudmark refused it on 4 August 2031 [F7].');
    const { deps, calls } = fakeDeps({ draft, onCall: c => (c.step.startsWith('repair:') ? 'Norland proposed a price cut in June 2031 [F5]. Sudmark has left it unsigned [F7].' : undefined) });
    const run = await runWriterV2(input(), deps, { dir, capUsd: 1 });
    const repair = calls.filter(c => c.step.startsWith('repair:'));
    expect(repair).toHaveLength(1);
    expect(repair[0].user).toContain('# Sudmark Is Buying');
    expect(repair[0].user).toContain('not_in_fact');
    expect(run.result!.note).not.toContain('refused');
  });
  it('removes a sentence that cannot be repaired, and says so', async () => {
    const bad = 'Sudmark lost 4,000 jobs.';
    const { deps } = fakeDeps({ draft: DRAFT.replace('Cheap power is tempting', `${bad} Cheap power is tempting`), onCall: c => (c.step.startsWith('repair:') ? `${bad} Cheap power is tempting.` : undefined) });
    const run = await runWriterV2(input(), deps, { dir, capUsd: 1 });
    expect(run.result!.note).not.toContain('4,000');
    expect(run.result!.note).toContain('Cheap power is tempting.');
    expect(run.result!.dropped).toMatchObject([{ sentence: bad, reason: 'number_without_fact' }]);
  });
  it('undoes a final edit that adds a fact or breaks a check', async () => {
    const old = 'Norland proposed a price cut in June 2031 [F5]. Sudmark has left it unsigned [F7]. Cheap power is tempting, but it does not remove the danger.';
    const { deps } = fakeDeps({ onCall: c => (c.step === 'final-read' ? JSON.stringify({ edits: [
      { old, new: `${old} Ostia approved the budget in July 2031 [F8].` },
      { old: '- The cost of the cable is unknown.', new: '- Nobody has published the cost of the cable.' },
    ] }) : undefined) });
    const { note } = (await runWriterV2(input(), deps, { dir, capUsd: 1 })).result!;
    expect(note).not.toContain('approved the budget');
    expect(note).toContain('Nobody has published the cost');
  });
});

describe('writer v2 own index', () => {
  const hit = (n: number, extra = {}) => ({ title: `Paper ${n}`, abstract: 'A finding about grids. '.repeat(40), year: 2030, doi: `10.1/${n}`, url: null, raw: { primary_location: { source: { display_name: 'Grid Journal' } } }, ...extra });
  it('skips retracted papers and thin abstracts, and keeps one paper', async () => {
    const asked: string[] = [];
    const pages = await searchCorpus('grid', {
      find: async () => [hit(1, { abstract: 'Short.' }), hit(2, { raw: { is_retracted: true } }), hit(3), hit(4), hit(5)],
      isRetracted: async doi => { asked.push(doi); return doi === '10.1/3'; },
      restore: async () => null,
    });
    expect(pages.map(p => p.url)).toEqual(['https://doi.org/10.1/4']);
    expect(pages[0]).toMatchObject({ publisher: 'Grid Journal', type: expect.stringContaining('academic') });
    expect(asked).toEqual(['10.1/3', '10.1/4']);
  });
});

describe('writer v2 abstracts', () => {
  const real = 'The tariff did not reduce imports in the first year but the tariff did reduce imports in the second year and the effect was not reversed.';
  it('rebuilds an OpenAlex abstract word for word, negations included', () => {
    const inv: Record<string, number[]> = {};
    real.split(' ').forEach((w, i) => (inv[w] ??= []).push(i));
    expect(invertedIndexToText(inv)).toBe(real);
    expect(invertedIndexToText({})).toBeNull();
  });
  it('never uses a stored word list: the exact abstract comes back, or the paper is left out', async () => {
    const damaged = Array.from({ length: 180 }, (_, i) => `word${i}`).join(' ');
    expect(isWordListAbstract(damaged)).toBe(true);
    expect(isWordListAbstract(real.repeat(3))).toBe(false);
    const row = (doi: string) => ({ title: doi, abstract: damaged, year: 2030, doi, url: null });
    const pages = await searchCorpus('grid', { find: async () => [row('10.1/lost'), row('10.1/back')], isRetracted: async () => false, restore: async doi => (doi === '10.1/back' ? `${real} `.repeat(6) : null) });
    expect(pages.map(p => p.title)).toEqual(['10.1/back']);
    expect(pages[0].text).toContain('did not reduce');
  });
});

describe('writer v2 retractions', () => {
  const answer = (crossref: any) => {
    mockProvider.mockImplementation(async (name: string) => {
      if (name === 'crossref' && crossref) return crossref;
      throw new Error('HTTP 503');
    });
  };
  it('leaves out a paper that nobody could check', async () => {
    answer(null);
    expect(await isRetracted('10.9999/unknown-paper')).toBe(true);
  });
  it('reads the retraction that Crossref lists on the paper, and keeps a clean one', async () => {
    answer({ message: { type: 'journal-article', 'updated-by': [{ type: 'retraction' }] } });
    expect(await isRetracted('10.9999/pulled')).toBe(true);
    answer({ message: { type: 'journal-article' } });
    expect(await isRetracted('10.9999/clean')).toBe(false);
  });
});

describe('writer v2 cut answers', () => {
  const call = { step: 'x', role: 'reader' as const, system: '', user: '', maxTokens: 10 };
  const store = (replies: Array<string | undefined>) => new RunStore(mkdtempSync(path.join(tmpdir(), 'cut-')), 1, {
    family: () => 'glm', log: () => {}, llm: async () => ({ content: '{"facts":[]}', family: 'glm', model: 'm', costUsd: 0.01, incomplete: replies.shift() }),
  } as any);
  it('asks once more, charges both, and stops when cut twice', async () => {
    const once = store(['cut']);
    expect(await once.ask(call)).toBe('{"facts":[]}');
    expect(once.spentUsd).toBeCloseTo(0.02);
    await expect(store(['cut', 'cut']).ask(call)).rejects.toThrow('twice');
  });
  it('knows a cut answer and a leaked reasoning', () => {
    expect(incompleteAnswer({ finishReason: 'stop' })).toBeUndefined();
    expect(incompleteAnswer({ finishReason: 'length' })).toContain('cut');
    expect(incompleteAnswer({ finishReason: 'stop', fromReasoning: true })).toContain('reasoning');
  });
});

describe('writer v2 open sources', () => {
  const long = 'Power cable agreement between ministries and grid operators. '.repeat(15);
  const answers: Record<string, any> = {
    'federalregister.gov': { results: [{ title: 'Power cable notice', document_number: '2031-1', abstract: long, html_url: 'https://www.federalregister.gov/d/1', publication_date: '2031-01-02', agencies: [{ name: 'Energy Department' }] }] },
    'govinfo.gov': { results: [{ title: 'Speech on power cable', packageId: 'CREC-2031-02-03', dateIssued: '2031-02-03' }, { title: 'Old power cable hearing', packageId: 'CHRG-0', dateIssued: '1999-02-03' }, { title: 'Hearing on power cable', packageId: 'CHRG-1', granuleId: null, dateIssued: '2031-02-03', governmentAuthor: ['Senate'] }] },
    'publications.europa.eu': { results: { bindings: [{ celex: { value: '32031R0001' }, title: { value: 'Regulation on power cable' }, date: { value: '2031-03-04' } }] } },
    'worldbank.org': { documents: { D1: { display_title: 'Power cable report', url: 'http://documents.worldbank.org/x', abstracts: { 'cdata!': long }, docdt: '2031-04-05T00:00:00Z' }, facets: {} } },
    'api.datacite.org': { data: [{ attributes: { doi: '10.7910/DVN/1', titles: [{ title: 'Power cable data' }], descriptions: [{ description: `<p>${long}</p>` }], published: '2031-05-06', publisher: 'Grid Lab' } }] },
    'ebi.ac.uk': { resultList: { result: [{ title: 'Closed', doi: '10.2/a', license: 'cc by-nc', abstractText: long }, { title: 'Power cable health', doi: '10.2/b', license: 'cc by', abstractText: long, firstPublicationDate: '2031-06-07' }] } },
    'www.gov.uk': { results: [{ title: 'Power cable treaty', link: '/government/treaties/x', description: 'A treaty', public_timestamp: '2031-09-10T00:00:00Z' }] },
    'api.openalex.org': { results: [{ title: 'Power cable paper', doi: 'https://doi.org/10.4/d', publication_date: '2031-08-11', abstract_inverted_index: { Power: [0], cable: [1], agreement: [2] }, primary_location: { source: { display_name: 'Grid Review', is_core: true } } }, { title: 'Power cable in a journal nobody vetted', doi: 'https://doi.org/10.4/z', publication_date: '2031-08-11', abstract_inverted_index: { Power: [0] }, primary_location: { source: { display_name: 'Pay to print', is_core: false } } }] },
    'api.archives-ouvertes.fr': { response: { docs: [{ title_s: ['Power cable, a French view'], abstract_s: [long], producedDate_tdate: '2031-08-13T00:00:00Z', uri_s: 'https://hal.science/hal-1' }] } },
    'www.osti.gov': [{ osti_id: 7, title: 'Power cable test', description: long, publication_date: '2031-08-12T00:00:00Z', research_orgs: ['Grid Laboratory'] }],
    'api.gdeltproject.org': { articles: [{ title: 'Power cable signed', url: 'https://news.test/a', seendate: '20310913T101500Z', domain: 'news.test' }] },
    'reliefweb.int': { data: [{ fields: { title: 'Power cable update', body: long, url_alias: 'https://reliefweb.int/report/x', date: { original: '2031-08-09T00:00:00+00:00' }, source: [{ name: 'Relief Agency' }] } }] },
  };
  const reply = async (url: string) => { const k = Object.keys(answers).find(h => new URL(url).hostname.endsWith(h)); if (!k) throw new Error('HTTP 500'); return answers[k]; };
  const csv = 'number,url,sha1,latestPubDate,title,latestPDF,latestHTML\nR1,reports/R1.html,x,2031-09-01,"Power Cable Agreements, Explained",files/r1.pdf,files/r1.html\nR2,reports/R2.html,x,2031-09-02,Fish,files/r2.pdf,files/r2.html\n';
  const rss = '<rss version="2.0"><channel><title>x</title><item><title>Power cable outlook</title><link>https://institute.test/a</link><pubDate>Mon, 08 Sep 2031 10:00:00 GMT</pubDate><description>On the agreement</description></item></channel></rss>';
  const text = async (url: string) => { if (url.endsWith('.csv')) return csv; if (url.includes('csis.org')) return rss; if (url.includes('arxiv.org')) return `<feed><title>x</title><entry><id>http://arxiv.org/abs/3108.1</id><published>2031-08-14T00:00:00Z</published><title>Power cable\n model</title><summary>${long}</summary></entry></feed>`; throw new Error('HTTP 404'); };
  const http = { get: reply, post: reply, text };

  it('reads the documented answer of every source', async () => {
    for (const s of OPEN_SOURCES) {
      const pages = await s.find('power cable agreement', http, 'k');
      expect([s.id, pages.length]).toEqual([s.id, 1]);
      expect(pages[0]).toMatchObject({ title: expect.stringMatching(/ower cable/i), url: expect.stringMatching(/^https:/), date: expect.stringMatching(/^2031-0\d(-\d\d)?$/) });
      expect(pages[0].text).not.toContain('<');
    }
  });
  it('skips a source without its free key, survives a dead one, never logs an address', async () => {
    const logs: string[] = [];
    const asked: string[] = [];
    const pages = await searchOpenSources('power cable agreement', {
      env: {}, isRetracted: async d => d === '10.7910/DVN/1', read: async () => long, log: l => logs.push(l),
      http: { get: async u => { asked.push(u); if (u.includes('worldbank')) throw new Error('fetch failed https://x?api_key=secret'); return reply(u); }, post: reply, text },
    });
    expect(asked.join()).not.toContain('reliefweb');
    expect(logs.join()).toContain('world-bank: unavailable');
    expect(logs.join()).not.toContain('secret');
    expect(pages.map(p => p.type)).toEqual(['official document', 'government research report', 'academic paper, read as abstract', undefined]);
    expect(pages.map(p => p.publisher)).not.toContain('Grid Lab');
  }, 15_000);
  it('still finds research when OpenAlex refuses', async () => {
    const pages = await searchOpenSources('power cable agreement', {
      env: {}, isRetracted: async () => false, read: async () => '', log: () => {},
      http: { ...http, get: async u => { if (u.includes('openalex')) throw new Error('HTTP 429'); return reply(u); } },
    }, OPEN_SOURCES.filter(s => ['openalex', 'hal', 'arxiv'].includes(s.id)));
    expect(pages.map(p => p.publisher)).toEqual(['HAL']);
    expect([isPrimary('preprint, read as abstract'), isPrimary('academic paper, read as abstract')]).toEqual([false, true]);
  });
  it('stops asking a source that failed twice in a row', async () => {
    let calls = 0;
    const failures = new Map<string, number>();
    const dead = [{ id: 'dead', kind: 'press' as const, what: '', licence: '', find: async () => { calls++; throw new Error('timeout'); } }];
    for (let i = 0; i < 4; i++) await searchOpenSources('power cable', { http, env: {}, read: async () => '', isRetracted: async () => false, log: () => {}, failures }, dead);
    expect(calls).toBe(2);
  });
  it('reads the official machine address and refuses a page that only shares its title', async () => {
    const asked: string[] = [];
    const run = (body: string) => searchOpenSources('power cable agreement', { http, env: {}, isRetracted: async () => false, log: () => {}, read: async u => { asked.push(u); return body; } },
      OPEN_SOURCES.filter(s => s.id === 'eur-lex'));
    expect(await run('Regulation on something else entirely, about fish. '.repeat(20))).toEqual([]);
    expect((await run(long))[0].url).toContain('eur-lex.europa.eu');
    expect(asked[0]).toBe('https://publications.europa.eu/resource/celex/32031R0001');
    const [fr] = await OPEN_SOURCES[0].find('power cable', http, '');
    expect(fr.readAt).toBe('https://www.govinfo.gov/content/pkg/FR-2031-01-02/html/2031-1.htm');
  });
  it('never takes a block page for a document, and opens the first part of an EU file', async () => {
    const wall = '<body><p>Due to aggressive automated scraping, programmatic access to these sites is limited to our developer APIs.</p><p>Complete the CAPTCHA (bot test) below and click Request Access.</p></body>';
    const html = { 'content-type': 'text/html' };
    const serve = (pages: Record<string, () => Response>) => (async (u: string) => (pages[new URL(u).pathname] ?? (() => new Response('', { status: 404 })))()) as any;
    expect(await openPage('https://wall.test/doc', serve({ '/doc': () => new Response(wall, { headers: html }) }))).toEqual({ text: '', reason: 'block page' });
    expect(isBlockPage(`${long.repeat(8)} captcha`)).toBe(false);
    const eu = serve({
      '/celex/1': () => new Response('<a href="http://eu.test/cellar/x/DOC_2">b</a><a href="http://eu.test/cellar/x/DOC_1">a</a>', { status: 300, headers: html }),
      '/cellar/x/DOC_1': () => new Response(`<body><p>${long}</p></body>`, { headers: { 'content-type': 'application/xhtml+xml' } }),
    });
    expect((await openPage('https://eu.test/celex/1', eu)).text).toContain('Power cable');
    expect((await openPage('https://us.test/a.htm', serve({ '/a.htm': () => new Response(`<html><body><pre>${long}</pre></body></html>`, { headers: html }) }))).text).toContain('Power cable');
    expect((await openPage('https://old.test/a', serve({ '/a': () => new Response(`<html><body><div>${long}<br>A second line of the old report, without any paragraph.</div></body></html>`, { headers: html }) }))).text).toContain('A second line of the old report');
    expect((await openPage('https://wait.test/a', serve({ '/a': () => new Response('challenge', { status: 202, headers: html }) }))).reason).toBe('HTTP 202');
  });
  it('prefers the recent document and drops one that only shares a word or two', async () => {
    const page = (title: string, date: string, text: string) => ({ title, date, text, url: `https://x.org/${date}` });
    const old = page('Power cable agreement', '1959-01-01', long), recent = page('Power cable agreement', '2031-01-01', long);
    const stray = page('State agreement on cable rules', '2032-01-01', 'Agreement on cable rules between a state and an agency. '.repeat(15));
    const from = (kind: any, ...found: any[]) => ({ id: kind, kind, what: '', licence: '', find: async () => found });
    const pages = await searchOpenSources('power cable agreement ministries', { http, env: {}, read: async () => '', isRetracted: async () => false, log: () => {} },
      [from('official', stray), from('research', old), from('press', { ...old, date: '1960-01-01' }, recent)]);
    expect(pages.map(p => p.date)).toEqual(['1959-01-01', '2031-01-01']);
  });
  it('keeps only licences open to commercial reuse', () => {
    expect(['cc by', 'CC BY 4.0', 'cc0', 'https://creativecommons.org/licenses/by/4.0/', 'cc by-nc', 'CC BY-NC-SA', '', undefined].map(reusable)).toEqual([true, true, true, true, false, false, false, false]);
    expect(shortQuery('Will the Sudmark cable agreement with Ostia be signed in 2031 again?').split(' ')).toHaveLength(5);
    expect(matchScore('power cable', { title: 'Fish', url: '', text: 'cable' })).toBe(0.5);
  });
  it('reads Retraction Watch, reinstatements included', () => {
    expect(parseCsv('a,"b, ""c""\nd"\r\ne,f')).toEqual([['a', 'b, "c"\nd'], ['e', 'f']]);
    const set = retractedDois('Record ID,OriginalPaperDOI,RetractionNature\n1,10.1/A,Retraction\n2,10.1/b,Correction\n3,10.1/c,Retraction\n4,10.1/c,Reinstatement\n5,Unavailable,Retraction');
    expect([...set]).toEqual(['10.1/a']);
    expect(() => retractedDois('x,y\n1,2')).toThrow('unexpected columns');
  });
});

describe('writer v2 integrity of papers', () => {
  it('reads FLoRA and reports only contested findings', () => {
    const index = replicationIndex('id,doi_o,doi_r,year_r,outcome_replication\n1,10.1/A,10.2/x,2030,failed\n2,10.1/a,10.2/y,2031,successful\n3,10.1/b,10.2/z,2031,successful\n4,10.1/c,NA,NA,uninformative\n5,NA,10.2/z,2031,failed');
    expect([...index.keys()]).toEqual(['10.1/a', '10.1/b']);
    expect(replicationNote(index.get('10.1/a'))).toBe('replication attempts on record: 1 failed, 1 successful (latest https://doi.org/10.2/y), per FORRT FLoRA, CC BY 4.0');
    expect(replicationNote(index.get('10.1/b'))).toBeUndefined();
    expect(replicationNote(undefined)).toBeUndefined();
    expect(() => replicationIndex('a,b\n1,2')).toThrow('doi_o is missing');
  });
  it('recomputes p-values like a reference library', () => {
    expect(pValue.t(2.0, 28)).toBeCloseTo(0.0552852, 6);
    expect(pValue.F(3.1, 2, 57)).toBeCloseTo(0.0527226, 6);
    expect(pValue.chi2(3.841459, 1)).toBeCloseTo(0.05, 6);
    expect(pValue.z(1.959964)).toBeCloseTo(0.05, 6);
  });
  it('flags numbers that cannot hold and leaves honest ones alone', () => {
    const bad = ['t(28) = 2.00, p < .01', 'F(2, 57) = 3.10, p = .01', 'HR 1.42 (95% CI 1.50-1.87)', '45 of 120 patients (47.5%)'];
    const good = ['t(28) = 2.00, p = .055', 't(28) = 2.00, p = .028', '\u03c72(1) = 3.84, p = .05', 'F(2, 57) = 3.10, p > .05', 'HR 1.42 (95% CI 1.08\u20131.87)', 'fell by 12% (95% CI -15 to -9)', '45 of 120 patients (37.5%)', '1,045 of 2,090 (50%)', 'In 3 of 4 cases (75%)', 'chi(2)=0.246, p=0.6197', 'OR 1.18 \u00b1 .08 [95% CI 1.03, 1.36]', 'b = -.17, SE = .04 (95% CI [-.25, -.08])'];
    expect(bad.map(t => statIssues(t).length)).toEqual([1, 1, 1, 1]);
    expect(good.flatMap(statIssues)).toEqual([]);
  });
  it('tells the writer and the reader, and prints no arithmetic doubt', () => {
    const facts = [{ id: 'F1', fait: 'The trial found an effect.', extract: 'found an effect', srcRef: 'W1' }];
    const sources = [{ srcRef: 'W1', title: 'Trial', replication: 'replication attempts on record: 1 failed', arithmetic: '"45 of 120 (47.5%)" is 37.5%' }];
    const seen = renderDossier(facts, sources);
    expect(seen).toContain('CAUTION, replication attempts');
    expect(seen).toContain('CAUTION, numbers to check');
    const { note } = assemble(parseBlocks('# T\n\nThe trial found an effect [F1].'), facts, sources, []);
    expect(note).toContain('Note: replication attempts on record: 1 failed.');
    expect(note).not.toContain('47.5%');
  });
});

describe('writer v2 page reader', () => {
  const site = (robots: string, page: { status?: number; body?: string } = {}) => {
    const asked: string[] = [];
    const fetcher = async (u: string) => {
      asked.push(u);
      if (u.endsWith('/robots.txt')) return new Response(robots, { status: 200 });
      return new Response(page.body ?? `<nav><p>${'menu '.repeat(20)}</p></nav><article><p>${'A real paragraph of the article. '.repeat(3)}</p></article>`, { status: page.status ?? 200, headers: { 'content-type': 'text/html' } });
    };
    return { asked, fetcher };
  };
  it('reads the article and not the menu', async () => {
    const s = site('User-agent: *\nDisallow: /private');
    const text = await readPage('https://a.example/x', s.fetcher);
    expect(text).toContain('A real paragraph');
    expect(text).not.toContain('menu');
  });
  it('leaves a site alone when it says no', async () => {
    const closed = site('User-agent: *\nDisallow: /');
    expect(await readPage('https://b.example/x', closed.fetcher)).toBe('');
    expect(closed.asked).toEqual(['https://b.example/robots.txt']);
    const refused = site('', { status: 403 });
    expect(await readPage('https://c.example/x', refused.fetcher)).toBe('');
    expect(refused.asked).toHaveLength(2);
  });
  it('reads robots groups', () => {
    expect(disallowed('User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nDisallow: /admin # x\nDisallow:')).toEqual(['/admin']);
    expect(disallowed('User-agent: nomosxbot\nDisallow: /\n\nUser-agent: *\nDisallow:')).toEqual(['/']);
    expect(pageText('<body><p>short</p></body>')).toBe('');
  });
});

describe('writer v2 forecast', () => {
  const two = [{ name: 'A', description: 'a' }, { name: 'B', description: 'b' }];
  const vote = (...probabilities: number[]) => ({ baseRate: 'x', probabilities, reason: '', wouldChange: '' });
  it('never ends up surer than its forecasters', () => {
    const [a] = pool(two, [vote(60, 40), vote(60, 40), vote(60, 40)]);
    expect(a.probability).toBeCloseTo(0.6, 10);
    const [b] = pool(two, [vote(70, 30), vote(60, 40), vote(50, 50)]);
    expect([b.low, b.probability, b.high].map(x => Math.round(x * 100))).toEqual([50, 60, 70]);
  });
  it('refuses a vote that does not add up, is certain or has no base rate', () => {
    expect(validateVote(vote(60, 30), 2)).toContain('add up');
    expect(validateVote(vote(100, 0), 2)).toContain('from 1 to 97');
    expect(validateVote({ probabilities: [50, 50] }, 2)).toContain('base rate');
    expect(validateVote(vote(97, 3), 2)).toBeNull();
  });
  it('asks three families, shows them everything but the thesis', async () => {
    const { deps, calls } = fakeDeps();
    await runWriterV2(input(), deps, { dir, capUsd: 1, until: 'plan' });
    const asked = calls.filter(c => c.step.startsWith('forecast:'));
    expect(asked.map(c => deps.family(c.role))).toEqual(['glm', 'nemotron', 'qwen']);
    for (const c of asked) { expect(c.user).toContain('[F9]'); expect(c.user).not.toContain(PLAN.thesis); }
  });
  it('stops when one forecaster is missing', async () => {
    const { deps } = fakeDeps({ onCall: c => (c.step === 'forecast:forecaster' ? 'I cannot say.' : undefined) });
    await expect(runWriterV2(input(), deps, { dir, capUsd: 1 })).rejects.toThrow('forecast:forecaster');
  });
});

describe('final judge and jury on a finished run', () => {
  const seats = [{ provider: 'freepool', label: 'a', forceModel: 'nemotron' }, { provider: 'freepool', label: 'b', forceModel: 'qwen' }] as any[];
  const judgeDeps = (o: Partial<JudgeDeps> & { answer?: any } = {}) => {
    const asked: string[] = [];
    const deps: JudgeDeps = {
      log: () => {}, wait: async () => {}, seats, criteria: ['c1', 'c2'], familyOf: s => s.forceModel!,
      final: async (_s, user) => ({ content: JSON.stringify(o.answer ?? { checked: user.match(/\] SENTENCE:/g)!.length, deviations: [], publishable: true, reason: 'ok' }), family: 'kimi', model: 'k', costUsd: 0.05 }),
      vote: async (seat, id) => { asked.push(`${seat.label}/${id}`); return { id, label: id, passed: true, reason: 'yes', effectiveFamily: seat.forceModel }; },
      aggregate: m => ({ criteria: m[0].criteria, passedCount: 2, total: 2, allPassed: m.every(x => x.allPassed), costUsd: 0 }),
      ...o,
    };
    return { deps, asked };
  };
  const finished = async () => {
    const { deps } = fakeDeps();
    const { result } = await runWriterV2(input(), deps, { dir, capUsd: 1 });
    return { question: 'Q?', note: result!.note, facts: result!.facts, sentenceMap: result!.sentenceMap };
  };
  const store = (deps: any) => new RunStore(path.join(dir, 'judgement'), 1, deps);

  it('judges the very note the run wrote, and binds the verdict to its text', async () => {
    const run = await finished();
    const { deps, asked } = judgeDeps();
    const v = await judgeNote(store(deps), deps, run);
    expect(v).toMatchObject({ passed: true, judge: { checked: run.sentenceMap.length } });
    expect(v.noteSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(asked).toEqual(['a/c1', 'a/c2', 'b/c1', 'b/c2']);
  });
  it('refuses an edited note, a partial reading and another family', async () => {
    const run = await finished();
    const { deps } = judgeDeps();
    await expect(judgeNote(store(deps), deps, { ...run, note: run.note.replace(/Sudmark/g, 'Westmark') })).rejects.toThrow('not the one this run wrote');
    const lazy = judgeDeps({ answer: { checked: 1, deviations: [], publishable: true } }).deps;
    await expect(judgeNote(store(lazy), lazy, run)).rejects.toThrow('compared 1 sentences');
    const other = judgeDeps({ final: async () => ({ content: '{}', family: 'glm', model: 'g', costUsd: 0 }) }).deps;
    await expect(judgeNote(store(other), other, run)).rejects.toThrow('expected kimi');
  });
  it('does not pass on a substantive deviation, whatever the judge concludes', async () => {
    const run = await finished();
    const { deps } = judgeDeps({ answer: { checked: run.sentenceMap.length, deviations: [{ n: 1, deviation: 'wrong date', substantive: true }], publishable: true } });
    expect((await judgeNote(store(deps), deps, run)).passed).toBe(false);
  });
  it('never invents a silent vote, and asks only for the missing ones next time', async () => {
    const run = await finished();
    const down = judgeDeps({ vote: async (seat, id) => ({ id, label: id, passed: seat.label === 'a', reason: 'timeout', errored: seat.label === 'b', effectiveFamily: seat.forceModel }) }).deps;
    await expect(judgeNote(store(down), down, run)).rejects.toThrow('juror b gave no vote on c1');
    const { deps, asked } = judgeDeps();
    expect((await judgeNote(store(deps), deps, run)).passed).toBe(true);
    expect(asked).toEqual(['b/c1', 'b/c2']);
  });
});

describe('radar to writer v2', () => {
  const topic = (title: string) => ({ title, summary: `${title} summary`, source: 'Wire', publishedAt: new Date('2031-01-02') });
  const base = (verify: any, reasoning = 'matters') => ({
    log: () => {}, sweep: async () => [topic('A'), topic('B')], verify,
    triage: async (t: any[]) => ({ costUsd: 0.01, decisions: t.map((x, i) => ({ topic: x, reasoning, priority: i, forecastQuestion: `Will ${x.title}?` })) }),
  });
  it('keeps verified questions only, best first, and never passes the editor as evidence', async () => {
    const seen: any[] = [];
    const verify = async (q: any) => { seen.push(q); return { pass: q.topicTitle === 'A', motif: 'ambiguous', forecastQuestion: q.candidateForecastQuestion, costUsd: 0.01 }; };
    const out = await pickSubjects(base(verify) as any, '2031-01-03', 2);
    expect(seen.map(q => q.topicTitle)).toEqual(['B', 'A']);
    expect(seen[0].signalContext).not.toContain('matters');
    expect(out.subjects.map(s => s.question)).toEqual(['Will A?']);
    expect(out.refused).toEqual([{ title: 'B', reason: 'ambiguous' }]);
    expect(out.costUsd).toBeCloseTo(0.03);
  });
  it('stops when the editor-in-chief did not really choose', async () => {
    await expect(pickSubjects(base(async () => ({ pass: true }), 'Fallback: by source type') as any, '2031-01-03', 1)).rejects.toThrow('unavailable');
  });
});

describe('writer v2 helpers', () => {
  it('refuses a thesis that only describes the present', async () => {
    const past = { ...thesis('Dependence is high today.'), by: '2031-09-01' };
    const { deps, calls } = fakeDeps({ onCall: c => (c.step === 'theses' ? JSON.stringify({ candidates: [past, past, past], chosen: 0, reason: 'x', leastSure: 'y' }) : undefined) });
    await expect(runWriterV2(input(), deps, { dir, capUsd: 1 })).rejects.toThrow('forecast');
    expect(calls).toHaveLength(2);
  });
  it('splits sentences around abbreviations and moves tags inside', () => {
    expect(normalizeTags('It closed in March. [F12] Then it reopened.')).toBe('It closed in March [F12]. Then it reopened.');
    expect(sentencesOf('- The U.S. Senate voted 50-49 [F1]. **Trump agreed.** Mr. Smith left on 3.5 terms [F2, F3].')).toHaveLength(3);
    expect(tagsOf('x [F2, F3] [F2].')).toEqual(['F2', 'F3']);
  });
  it('keeps blocks when parsing and rendering', () => {
    expect(renderBlocks(parseBlocks(DRAFT))).toBe(DRAFT);
    expect(countWords('# A b\n\nc [F1] d')).toBe(4);
  });
  it('catches an invented day, in both date orders', () => {
    expect(strayNumbers('It ended on 4 August 2031.', 'It ended in August 2031')).toEqual(['4']);
    expect(strayNumbers('It ended on August 4, 2031.', 'It ended in July 2031')).toEqual(['4', 'august']);
    expect(strayNumbers('It cost 4,000 and may rise.', 'about 4000')).toEqual([]);
    expect(withoutOpeningWord('Then Norland closed it.')).toBe('Norland closed it.');
    expect(withoutOpeningWord('Norland closed it.')).toBe('Norland closed it.');
  });
  it('counts names in copied runs, like the judge', () => {
    expect(longestSharedRun('a Palestinian state with East Jerusalem as its capital', 'independent Palestinian state with East Jerusalem as its capital, in return')).toBe(8);
  });
  it('rounds to 100', () => {
    expect(wholePercents([0.798, 0.176, 0.026])).toEqual([80, 17, 3]);
    expect(wholePercents([0.333, 0.333, 0.333]).reduce((a, b) => a + b)).toBe(100);
  });
  it('rejects a plan whose tests are past or whose thesis always holds', () => {
    const known = new Set([...FACTS.map(f => f[0]), 'F10']);
    expect(validatePlan(PLAN, known, '2031-09-01')).toBeNull();
    expect(validatePlan(PLAN, known, '2032-06-01')).toMatch('each test');
    expect(validatePlan({ ...PLAN, scenarios: PLAN.scenarios.map(s => ({ ...s, thesisHolds: true })) }, known, '2031-09-01')).toMatch('one or two');
    expect(validatePlan(PLAN, new Set(['F1']), '2031-09-01')).toMatch('unknown fact ids');
  });
  it('reads dates, windows, hosts and JSON', () => {
    expect([eventDate('On March 3, 2031 x'), eventDate('9 May 2031'), eventDate('in June 2031'), eventDate('in 2030'), eventDate('no')]).toEqual(['2031-03-03', '2031-05-09', '2031-06', '2030', '']);
    expect(bestWindow(OWN_TEXT, ['norland'], 600).text).toContain('Norland');
    expect([isExcluded('https://www.bis.org/x'), isExcluded('https://notbis.org/x'), isExcluded('nope')]).toEqual([true, false, true]);
    expect(lastJson('I weigh {this}.\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
  it('refuses a base whose sources are missing', () => {
    const facts = [{ id: 'F1', fait: 'a', extract: 'b', srcRef: 'V20' }];
    expect(fromLegacy('q', '2031-09-01', facts, [[{ srcRef: 20, title: 'T', type: 'think_tank' }]]).sources[0]).toMatchObject({ srcRef: 'V20', type: 'think tank' });
    expect(() => fromLegacy('q', '2031-09-01', facts, [[]])).toThrow('unknown sources: V20');
  });
});

it('contains no topic-specific data', () => {
  const root = path.join(process.cwd(), 'lib/agent/writer-v2');
  const code = readdirSync(root).map(f => readFileSync(path.join(root, f), 'utf8')).join('\n');
  expect(code).not.toMatch(/saudi|riyadh|israel|palestin|abraham|iran|turk|pakistan|trump|eisenkot|mecca|gulf|houthi|\b20[23]\d\b/i);
});
