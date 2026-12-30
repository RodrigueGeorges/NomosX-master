import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseJson } from '../json-utils';
import type { LlmCall, LlmReply, WriterDeps } from './types';

export class BudgetExceededError extends Error {}
export class WriterStopError extends Error {}

/** Upper bound reserved before each call, so the cap holds BEFORE spending. */
const RESERVE_USD: Record<string, number> = { writer: 0.12, critic: 0.12, reader: 0.02, checker: 0.03, forecaster: 0.02 };

/**
 * Checkpoints and money. A checkpoint is reused only when the hash of its
 * inputs matches: a leftover file from a previous version can never stand in
 * for a fresh answer.
 */
export class RunStore {
  spentUsd = 0;
  readonly calls: Array<{ step: string; role: string; model: string; costUsd: number }> = [];

  constructor(private readonly dir: string, private readonly capUsd: number, private readonly deps: WriterDeps) {
    mkdirSync(dir, { recursive: true });
    this.ledger = path.join(dir, 'ledger.jsonl');
    // The ledger is written after every call: a crashed run still counts.
    if (existsSync(this.ledger)) {
      for (const line of readFileSync(this.ledger, 'utf8').split('\n').filter(Boolean)) this.spentUsd += JSON.parse(line).costUsd;
    }
  }

  private readonly ledger: string;

  async step<T>(name: string, inputs: unknown, run: () => Promise<T>): Promise<T> {
    const file = path.join(this.dir, `${name}.json`);
    const inputHash = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    if (existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (saved.inputHash === inputHash) {
        this.deps.log(`[writer-v2] ${name}: reused`);
        return saved.output as T;
      }
      this.deps.log(`[writer-v2] ${name}: inputs changed, recomputing`);
    }
    const before = this.spentUsd;
    const callsBefore = this.calls.length;
    const output = await run();
    const costUsd = this.spentUsd - before;
    writeFileSync(file, JSON.stringify({
      inputHash, costUsd, calls: this.calls.slice(callsBefore), savedAt: new Date().toISOString(), output,
    }, null, 1));
    this.deps.log(`[writer-v2] ${name}: done, $${costUsd.toFixed(4)} (total $${this.spentUsd.toFixed(4)})`);
    return output;
  }

  reserve(usd: number, what: string): void {
    if (this.spentUsd + usd > this.capUsd) {
      throw new BudgetExceededError(`${what}: $${this.spentUsd.toFixed(3)} spent, cap $${this.capUsd.toFixed(2)}`);
    }
  }

  charge(usd: number, step: string, role = '', model = ''): void {
    this.spentUsd += usd;
    const entry = { step, role, model, costUsd: usd };
    this.calls.push(entry);
    appendFileSync(this.ledger, `${JSON.stringify(entry)}\n`);
  }

  private async askOnce(call: LlmCall): Promise<LlmReply> {
    this.reserve(RESERVE_USD[call.role] ?? 0.12, call.step);
    const reply = await this.deps.llm(call);
    this.charge(reply.costUsd, call.step, call.role, reply.model);
    return reply;
  }

  async ask(call: LlmCall): Promise<string> {
    let reply = await this.askOnce(call);
    if (reply.incomplete) {
      this.deps.log(`[writer-v2] ${call.step}: ${reply.incomplete}, asked once more`);
      reply = await this.askOnce(call);
    }
    const expected = this.deps.family(call.role);
    if (reply.family !== expected) {
      throw new WriterStopError(`${call.step}: answered by ${reply.family}, expected ${expected}. No silent fallback.`);
    }
    if (reply.incomplete) throw new WriterStopError(`${call.step}: ${reply.incomplete}, twice`);
    if (!reply.content.trim()) throw new WriterStopError(`${call.step}: empty answer`);
    return reply.content;
  }

  /** Free reasoning, then one JSON block. One retry on an unreadable block. */
  async askData<T>(call: LlmCall, valid: (data: any) => string | null): Promise<T> {
    let problem = '';
    for (let attempt = 1; attempt <= 2; attempt++) {
      const user = attempt === 1 ? call.user
        : `${call.user}\n\nYour previous answer could not be used: ${problem}. Answer again and end with the complete JSON block.`;
      const data = lastJson(await this.ask({ ...call, user }));
      problem = data === null ? 'no readable JSON block' : valid(data) ?? '';
      if (!problem) return data as T;
      this.deps.log(`[writer-v2] ${call.step}: answer ${attempt} refused, ${problem}`);
    }
    throw new WriterStopError(`${call.step}: ${problem}`);
  }
}

/** The last fenced JSON block, or the last top-level object of the text. */
export function lastJson(text: string): any | null {
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map(m => m[1]);
  for (const candidate of fenced.reverse()) {
    try { return JSON.parse(candidate); } catch { /* try the next one */ }
  }
  const start = text.indexOf('{');
  if (start < 0) return null;
  try { return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1)); } catch { /* tolerant parse below */ }
  return parseJson(text.slice(start));
}

/** A cut answer is closed by the JSON repair and then looks whole: it must never pass for one. */
export function incompleteAnswer(res: { finishReason?: string; fromReasoning?: boolean }): string | undefined {
  if (res.fromReasoning) return 'only its private reasoning came back';
  return res.finishReason === 'length' ? 'the answer was cut at its length limit' : undefined;
}
