import { deterministicEntityCheck } from '../fact-verifier';
import { SCENARIO_SLOT } from './draft';
import { longestSharedRun, normalizeTags, parseBlocks, plain, renderBlocks, sentencesOf, tagsOf, type Block } from './markdown';
import { scenarioTable } from './plan';
import { WriterStopError, type RunStore } from './run-store';
import { longDate, strayNumbers } from './numbers';
import type { CheckIssue, Fact, Plan, ScenarioEstimate, WriterDeps, WriterInput } from './types';

const MAX_SHARED_WORDS = 7;
const REPAIR_ROUNDS = 2;

const SENSE_SYSTEM = `For each pair decide whether the published sentence has the same sense, strength and modality as the source facts.
Answer NO if: a soft stance hardens, one person or institute becomes a group or an official position, a possibility becomes a certainty, a cause or an order of events is added, or the intensity grows.
ALLOWED: a date the facts carry, the past tense for a past event, a neutral rewording, leaving a detail out.
Answer one line per pair: "PAIR n: YES" or "PAIR n: NO - <reason>".`;

const ANALYSIS_SYSTEM = `You audit the analysis sentences of a think-tank note. They carry no citation, so they must not state new facts.
For each sentence decide: does it assert an event, an act, a position, a number or a date that is NOT in the dossier, or that the dossier contradicts?
Interpretation, judgement, recommendation, forecast and statements about the note itself are fine.
Answer one line per sentence: "PAIR n: YES" (clean) or "PAIR n: NO - <the unsupported or contradicted assertion>".`;

interface Unit { block: number; sentence: string; facts: Fact[] }

function verdicts(text: string, count: number): Array<{ pass: boolean; detail: string } | null> {
  return Array.from({ length: count }, (_, i) => {
    const m = text.match(new RegExp(`PAIR\\s+${i + 1}\\s*:\\s*\\**(YES|NO)\\**(?:\\s*[-—–:]\\s*([^\\n]+))?`, 'i'));
    return m ? { pass: m[1].toUpperCase() === 'YES', detail: (m[2] ?? '').slice(0, 240) } : null;
  });
}

/**
 * "Then Norland closed" must not be read as an entity called "Then Norland".
 * Without this the entity check pushes the writer towards sentences that all
 * start with a proper noun.
 */
export const withoutOpeningWord = (sentence: string): string => sentence.replace(
  /^["“]?(?:Then|However|Yet|Still|Meanwhile|Instead|Now|So|Even|Only|Once|Since|Until|Today|Later|Earlier|Also|Nor|Not|Here|There|What|Why|How|Some|Most|Both|Each|Every|No|One|Two|Three|Four|Under|Between|Against|Among|Because|Although|Though|Unlike|Like|From|To|Of|Where|Who|Neither|Either|Until|Through|Within|Without|Despite)\s+(?=[A-Z])/, '');

export class Verifier {
  /** Sentence + facts already judged: an unchanged sentence is not re-tested. */
  private readonly seen = new Map<string, { reason: string; detail: string } | null>();
  private readonly dossierText: string;
  private readonly allowedNumbers: string;

  constructor(
    private readonly store: RunStore, private readonly deps: WriterDeps, private readonly input: WriterInput,
    private readonly plan: Plan, scenarios: ScenarioEstimate[],
  ) {
    this.dossierText = input.facts.map(f => `${f.fait} ${f.extract} ${f.context ?? ''}`).join(' ');
    this.allowedNumbers = [scenarioTable(scenarios), plan.thesis, ...plan.tests.map(t => `${t.question} ${t.by}`), longDate(plan.horizon), longDate(input.today), ...plan.tests.map(t => longDate(t.by))].join(' ');
  }

  async check(blocks: Block[]): Promise<CheckIssue[]> {
    const issues: CheckIssue[] = [];
    const cited: Unit[] = [];
    const analysis: Unit[] = [];
    const byId = new Map(this.input.facts.map(f => [f.id, f]));

    blocks.forEach((b, i) => {
      if (b.kind === 'heading' || b.kind === 'slot') return;
      if (b.kind === 'table') {
        const cells = b.text.replace(/\|/g, ' ').trim();
        if (!/^[\s:-]+$/.test(cells)) analysis.push({ block: i, sentence: cells, facts: [] });
        return;
      }
      for (const sentence of sentencesOf(b.text)) {
        const ids = tagsOf(sentence);
        const unknown = ids.filter(id => !byId.has(id));
        if (unknown.length) { issues.push({ block: i, sentence, reason: 'unknown_fact', detail: unknown.join(', ') }); continue; }
        (ids.length ? cited : analysis).push({ block: i, sentence, facts: ids.map(id => byId.get(id)!) });
      }
    });

    const key = (u: Unit) => `${plain(u.sentence)}|${u.facts.map(f => f.id).join(',')}`;
    const settle = (u: Unit, problem: { reason: string; detail: string } | null) => this.seen.set(key(u), problem);
    const open = (units: Unit[]) => units.filter(u => !this.seen.has(key(u)));

    // Free deterministic checks first.
    for (const u of open(cited)) {
      const text = plain(u.sentence);
      const evidence = u.facts.map(f => `${f.extract} ${f.fait}`).join(' ');
      const run = Math.max(...u.facts.map(f => longestSharedRun(text, f.extract)));
      if (run > MAX_SHARED_WORDS) { settle(u, { reason: 'copied_words', detail: `${run} words in a row from the source` }); continue; }
      const ent = deterministicEntityCheck(withoutOpeningWord(text), evidence, u.facts.map(f => f.context ?? '').join(' '));
      const stray = strayNumbers(text, `${evidence} ${u.facts.map(f => f.context ?? '').join(' ')}`);
      const missing = [...new Set([...ent.missing, ...stray])];
      if (missing.length) settle(u, { reason: 'not_in_fact', detail: missing.join(', ') });
    }
    for (const u of open(analysis)) {
      const text = plain(u.sentence);
      const numbers = strayNumbers(text, this.allowedNumbers);
      if (numbers.length) settle(u, { reason: 'number_without_fact', detail: numbers.join(', ') });
    }

    // Sense, strength and modality, by the other model family.
    await this.batch(open(cited), 'sense', SENSE_SYSTEM, 6,
      (u, n) => `### PAIR ${n}\nSOURCE FACTS: ${u.facts.map(f => `${f.fait} (${f.context ?? ''})`).join(' | ')}\nPUBLISHED SENTENCE: ${plain(u.sentence)}`,
      (u, detail) => settle(u, { reason: 'sense', detail }));
    const facts = this.input.facts.map(f => `[${f.id}] ${f.fait}`).join('\n');
    await this.batch(open(analysis), 'analysis', ANALYSIS_SYSTEM, 20,
      (u, n) => `### PAIR ${n}\n${plain(u.sentence)}`,
      (u, detail) => settle(u, { reason: 'fact_in_analysis', detail }),
      `DOSSIER\n${facts}\n\nFORECAST OF THE NOTE (not a fact, allowed)\n${this.allowedNumbers}\n\nSENTENCES\n`);
    for (const u of open(analysis)) settle(u, null);

    // MiniCheck last: slowest. One pass, one evidence document per sentence.
    for (const u of open(cited)) {
      const document = u.facts.map(f => `${f.context ?? ''} ${f.extract}`).join('\n').slice(0, 3500);
      const v = await this.deps.minicheck(plain(u.sentence), document);
      if (!v) throw new WriterStopError('MiniCheck unavailable during verification');
      settle(u, v.supported ? null : { reason: 'minicheck', detail: v.detail });
    }

    for (const u of [...cited, ...analysis]) {
      const problem = this.seen.get(key(u));
      if (problem) issues.push({ block: u.block, sentence: u.sentence, ...problem });
    }
    return issues.sort((a, b) => a.block - b.block);
  }

  private async batch(
    units: Unit[], step: string, system: string, size: number,
    render: (u: Unit, n: number) => string, fail: (u: Unit, detail: string) => void, prefix = '',
  ): Promise<void> {
    for (let i = 0; i < units.length; i += size) {
      const group = units.slice(i, i + size);
      const user = prefix + group.map((u, k) => render(u, k + 1)).join('\n\n');
      const text = await this.store.ask({ step, role: 'checker', system, user, maxTokens: 2500 });
      const answers = verdicts(text, group.length);
      if (answers.some(a => a === null)) throw new WriterStopError(`${step}: unreadable verdict, nothing is assumed clean`);
      answers.forEach((a, k) => { if (!a!.pass) fail(group[k], a!.detail); });
    }
  }
}

const REPAIR_SYSTEM = `You repair ONE block of a note. You see the whole note so that the block still fits the argument.
Rewrite the whole block, not only the faulty sentence. Keep its role, its fact ids and its Markdown marker ("- " or "1. ") if it has one.
One fact per cited sentence, with the id before the full stop: "... in March [F12]." Own words, at most six words in a row from the source.
A cited sentence is checked alone, so name its actor instead of writing "it" or "they".
If a statement cannot be supported by the facts given, take it out and make the rest flow. Do not add a fact.
Output only the repaired block, on one line.`;

const oneLine = (text: string) => text.replace(/^```\w*\s*|\s*```$/g, '').replace(/\s*\n\s*/g, ' ').trim();

export async function verifyAndRepair(
  store: RunStore, deps: WriterDeps, input: WriterInput, draft: string, verifier: Verifier,
): Promise<{ blocks: Block[]; dropped: CheckIssue[]; repairs: number }> {
  const blocks = parseBlocks(draft).map(b => (b.kind === 'text' || b.kind === 'item' ? { ...b, text: normalizeTags(b.text) } : b));
  const byId = new Map(input.facts.map(f => [f.id, f]));
  let repairs = 0;
  let issues = await verifier.check(blocks);
  for (let round = 1; round <= REPAIR_ROUNDS && issues.length; round++) {
    deps.log(`[writer-v2] verify: ${issues.length} issues, repair round ${round}`);
    for (const i of issues) deps.log(`  ${i.reason} (${i.detail}): ${plain(i.sentence).slice(0, 110)}`);
    for (const index of [...new Set(issues.map(i => i.block))]) {
      const mine = issues.filter(i => i.block === index);
      const ids = [...new Set(tagsOf(blocks[index].text))].filter(id => byId.has(id));
      const facts = ids.map(id => `[${id}] ${byId.get(id)!.fait}\n    extract: "${byId.get(id)!.extract.slice(0, 600)}"`).join('\n');
      const user = `NOTE\n${renderBlocks(blocks)}\n\nBLOCK TO REPAIR\n${blocks[index].text}\n\nPROBLEMS\n${mine.map(m => `- "${plain(m.sentence)}": ${m.reason}, ${m.detail}`).join('\n')}\n\nFACTS OF THIS BLOCK\n${facts || 'none: this block is analysis only'}`;
      const text = oneLine(await store.ask({ step: `repair:${index}`, role: 'writer', system: REPAIR_SYSTEM, user, maxTokens: 1500 }));
      blocks[index] = { ...blocks[index], text: blocks[index].kind === 'table' ? text : normalizeTags(text) };
      repairs++;
    }
    issues = await verifier.check(blocks);
  }
  // Last resort: what still fails leaves the note.
  const dropped = issues;
  for (const issue of issues) {
    const b = blocks[issue.block];
    if (b.kind === 'table') { b.text = ''; continue; }
    const marker = b.text.match(/^([-*]|\d+\.)\s+/)?.[0] ?? '';
    b.text = marker + sentencesOf(b.text).filter(s => s !== issue.sentence).join(' ');
    if (b.text.trim() === marker.trim()) b.text = '';
  }
  return { blocks: blocks.filter(b => b.text), dropped, repairs };
}

const READ_SYSTEM = `You are the editor of a think tank, reading a finished note once from start to end.
Change as little as possible. Look only for: a repetition, a paragraph out of order, a missing link between two paragraphs, two sentences that contradict each other, a summary that does not match the text, a sentence that no longer makes sense.
Never add a fact, a number or a source. Never touch the fact ids or the line ${SCENARIO_SLOT}.
Return JSON only: {"edits":[{"old":"exact text of one whole paragraph or list item","new":"its replacement, or an empty string to delete it"}]}
Return an empty list if the note reads well.`;

/** One reading of the whole. An edit that fails verification is undone. */
export async function finalRead(
  store: RunStore, deps: WriterDeps, blocks: Block[], verifier: Verifier,
): Promise<{ blocks: Block[]; applied: number; undone: number }> {
  const data = await store.askData<{ edits: Array<{ old: string; new: string }> }>(
    { step: 'final-read', role: 'writer', system: READ_SYSTEM, user: renderBlocks(blocks), maxTokens: 4000 },
    d => (Array.isArray(d.edits) ? null : '"edits" must be a list'));
  let current = blocks;
  let applied = 0, undone = 0;
  for (const edit of data.edits) {
    const index = current.findIndex(b => b.text === (edit.old ?? '').trim());
    if (index < 0 || !['text', 'item'].includes(current[index].kind)) { undone++; continue; }
    const text = normalizeTags(oneLine(edit.new ?? ''));
    const next = text ? current.map((b, i) => (i === index ? { ...b, text } : b)) : current.filter((_, i) => i !== index);
    const before = new Set(tagsOf(current[index].text));
    const addsFact = tagsOf(text).some(id => !before.has(id));
    if (addsFact || (await verifier.check(next)).length) { undone++; continue; }
    current = next;
    applied++;
  }
  deps.log(`[writer-v2] final read: ${applied} edits kept, ${undone} undone`);
  return { blocks: current, applied, undone };
}
