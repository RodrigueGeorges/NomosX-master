import { createHash } from 'node:crypto';
import type { BinaryJudgeResult, CriteriaJudgment, JurySeat } from '../binary-criteria-judge';
import { normalizeTags } from './markdown';
import { lastJson, WriterStopError, type RunStore } from './run-store';
import type { Fact } from './types';

/**
 * Final judge, then jury, on a finished run. One tool for every note: nothing
 * here is written for a subject. It decides nothing about publication, it
 * writes a verdict tied to the exact text by its SHA-256.
 */
export interface JudgedNote { question: string; note: string; facts: Fact[]; sentenceMap: Array<{ sentence: string; facts: string[]; src: number[] }> }
export type Vote = CriteriaJudgment & { errored?: boolean; costUsd?: number; effectiveFamily?: string };

export interface JudgeDeps {
  final: (system: string, user: string) => Promise<{ content: string; family: string; model: string; costUsd: number; incomplete?: string }>;
  seats: JurySeat[];
  familyOf: (seat: JurySeat) => string;
  criteria: string[];
  vote: (seat: JurySeat, criterion: string, note: string, question: string) => Promise<Vote>;
  aggregate: (members: BinaryJudgeResult[]) => BinaryJudgeResult;
  wait: (ms: number) => Promise<void>;
  log: (line: string) => void;
}

export interface Deviation { n: number; sentence: string; deviation: string; substantive: boolean }
export interface Verdict {
  noteSha256: string;
  judge: { publishable: boolean; deviations: Deviation[]; reason: string; checked: number };
  jury: Pick<BinaryJudgeResult, 'criteria' | 'passedCount' | 'total' | 'allPassed' | 'error'>;
  passed: boolean;
  costUsd: number;
}

const PRODUCER = 'glm';
const TRIES = 4;
const SPACING_MS = 20_000;

const SYSTEM = `You are the senior editor who has the last word on a research note. You did not write it.
Each numbered sentence comes with the exact extracts it relies on. Compare them one by one. List every deviation:
- an entity, number or date absent from the extracts, or contradicted by them
- a change of modality or strength: should becomes is, did not welcome becomes rejected, possible becomes certain
- a cause, a sequence or an intensity the extracts do not carry
- two claims fused although the extracts do not support the link
- a statement about today that rests on evidence too old for it
- more than 7 consecutive words copied outside quotation marks
Then read the whole note: does the argument hold, are the scenarios fair, does the headline claim more than the note shows?
The method line, the scenario table, the tests, the limits and the bibliography are structure, not claims to source.

"substantive" is true for anything about an entity, a date, a number, a modality or a cause.
"publishable" is false if one deviation is substantive.
Return JSON only: {"checked":<sentences compared>,"deviations":[{"n":1,"deviation":"","substantive":true}],"publishable":true,"reason":"one sentence"}`;

const flat = (s: string) => normalizeTags(s).replace(/\[\d+\]/g, ' ').replace(/[*_]+/g, '').replace(/\s+/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim().toLowerCase();

export async function judgeNote(store: RunStore, deps: JudgeDeps, input: JudgedNote): Promise<Verdict> {
  const body = input.note.split('\n## Sources')[0];
  const text = flat(body);
  const lost = input.sentenceMap.filter(m => !text.includes(flat(m.sentence)));
  if (!input.sentenceMap.length || lost.length) {
    throw new WriterStopError(`the note is not the one this run wrote: ${lost.length || 'all'} mapped sentences are missing, first "${lost[0]?.sentence.slice(0, 80) ?? ''}"`);
  }
  const byId = new Map(input.facts.map(f => [f.id, f]));
  const pairs = input.sentenceMap.map((m, i) => {
    const evidence = m.facts.map(id => {
      const f = byId.get(id);
      if (!f) throw new WriterStopError(`fact ${id} is missing from the base`);
      return `"${f.extract.slice(0, 700)}" [fact: ${f.fait}]`;
    });
    return `[${i + 1}] SENTENCE: ${m.sentence}\n    EXTRACTS: ${evidence.join(' | ')}`;
  });
  const user = `QUESTION: ${input.question}\n\nTHE NOTE\n${input.note}\n\nCITED SENTENCES AND THEIR EXTRACTS\n${pairs.join('\n')}`;

  const judge = await store.step('8-judge', { SYSTEM, user }, async () => {
    store.reserve(0.2, 'final judge');
    const res = await deps.final(SYSTEM, user);
    store.charge(res.costUsd, 'final judge', 'judge', res.model);
    if (res.incomplete) throw new WriterStopError(`final judge: ${res.incomplete}`);
    if (res.family !== 'kimi') throw new WriterStopError(`final judge answered by ${res.family}, expected kimi`);
    const d = lastJson(res.content);
    if (typeof d?.publishable !== 'boolean' || !Array.isArray(d.deviations)) throw new WriterStopError('final judge: unreadable verdict');
    if (d.checked !== pairs.length) throw new WriterStopError(`final judge compared ${d.checked} sentences out of ${pairs.length}`);
    const deviations: Deviation[] = d.deviations.map((x: any) => ({ n: x.n, sentence: input.sentenceMap[x.n - 1]?.sentence ?? '', deviation: String(x.deviation ?? ''), substantive: x.substantive !== false }));
    return { publishable: d.publishable && !deviations.some(x => x.substantive), deviations, reason: String(d.reason ?? ''), checked: d.checked as number };
  });

  // A silent juror is asked again, alone and later. Its vote is never invented,
  // and every vote is saved: a second run asks only for what is missing.
  const members: BinaryJudgeResult[] = [];
  for (const seat of deps.seats) {
    const family = deps.familyOf(seat);
    if (family === PRODUCER) throw new WriterStopError(`juror ${seat.label} is of the writer's family`);
    const votes: CriteriaJudgment[] = [];
    for (const criterion of deps.criteria) {
      votes.push(await store.step(`9-jury-${seat.label}-${criterion}`, { note: input.note, question: input.question, criterion, seat: seat.label }, async () => {
        for (let attempt = 1; attempt <= TRIES; attempt++) {
          if (attempt > 1) await deps.wait(SPACING_MS * (attempt - 1));
          const v = await deps.vote(seat, criterion, input.note, input.question);
          store.charge(v.costUsd ?? 0, `jury:${criterion}`, seat.label);
          if (!v.errored && v.effectiveFamily === family) return { id: v.id, label: v.label, passed: v.passed, reason: v.reason };
          deps.log(`[judge] ${seat.label}/${criterion}: no vote (${v.errored ? v.reason.slice(0, 80) : `answered by ${v.effectiveFamily}`})`);
        }
        throw new WriterStopError(`juror ${seat.label} gave no vote on ${criterion}: run the same command again later, the other votes are kept`);
      }));
    }
    const passedCount = votes.filter(v => v.passed).length;
    members.push({ criteria: votes, passedCount, total: votes.length, allPassed: passedCount === votes.length, costUsd: 0, judgeFamily: family });
  }
  const { criteria, passedCount, total, allPassed, error } = deps.aggregate(members);
  return {
    noteSha256: createHash('sha256').update(input.note).digest('hex'),
    judge, jury: { criteria, passedCount, total, allPassed, error },
    passed: judge.publishable && allPassed && !error, costUsd: store.spentUsd,
  };
}
