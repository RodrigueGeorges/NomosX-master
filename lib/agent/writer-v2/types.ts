/**
 * Writer v2 — shared types.
 *
 * Nothing in this directory may contain topic-specific data: no actor, no
 * scenario name, no fact id, no date. Everything is derived from the question
 * and the dossier. A unit test enforces it.
 */

export interface Fact {
  id: string;
  fait: string;
  extract: string;
  srcRef: string;
  context?: string;
}

export interface SourceMeta {
  srcRef: string;
  title: string;
  type?: string;
  publisher?: string;
  date?: string;
  url?: string;
  text?: string;
  /** Replications on record that did not confirm it. Printed in the references. */
  replication?: string;
  /** Numbers that do not add up in the text we read. Internal: a lead to check, never printed. */
  arithmetic?: string;
}

export interface WriterInput {
  question: string;
  /** ISO date. "Latest state" and "already met" are judged against it. */
  today: string;
  facts: Fact[];
  sources: SourceMeta[];
}

export type Role = 'writer' | 'critic' | 'reader' | 'checker';
export type Family = 'glm' | 'kimi' | 'nemotron';

export interface LlmCall {
  step: string;
  role: Role;
  system: string;
  user: string;
  maxTokens: number;
  json?: boolean;
}

export interface LlmReply {
  content: string;
  family: string;
  model: string;
  costUsd: number;
}

export interface WebPage {
  title: string;
  url: string;
  text: string;
  date?: string;
  publisher?: string;
  /** Official machine address of the text, when it differs from the page we cite. */
  readAt?: string;
  /** Words of a summary that help to choose the page. Never read as its text. */
  hint?: string;
  /** Set when the provider knows it. Otherwise the host decides. */
  type?: string;
}

export interface MiniVerdict {
  supported: boolean;
  detail: string;
}

export interface ScenarioEstimate {
  name: string;
  description: string;
  probability: number;
  low: number;
  high: number;
}

/** Everything that touches the outside world, injected so a dry run costs $0. */
export interface WriterDeps {
  family: (role: Role) => Family;
  llm: (call: LlmCall) => Promise<LlmReply>;
  search: (query: string) => Promise<WebPage[]>;
  /** null = verifier unavailable. The run stops: never a silent pass. */
  minicheck: (claim: string, document: string) => Promise<MiniVerdict | null>;
  forecast: (input: {
    question: string;
    scenarios: Array<{ name: string; description: string }>;
    evidence: string[];
    context: string;
  }) => Promise<{ scenarios: ScenarioEstimate[]; costUsd: number }>;
  log: (line: string) => void;
}

export interface Thesis {
  claim: string;
  why: string;
  for: string[];
  against: string[];
  /** ISO date by which the claim is right or wrong. */
  by: string;
  breaksIf: string;
}

export interface ThesesResult {
  candidates: Thesis[];
  chosen: number;
  reason: string;
  leastSure: string;
}

export const WEAKNESS_KINDS = [
  'ANTECEDENT', 'LATEST_STATE', 'OTHER_CAUSE', 'DENIAL',
  'OVERSTATEMENT', 'CONTRADICTION', 'MISSING_MEASURE', 'WEAK_SOURCE',
] as const;
export type WeaknessKind = (typeof WEAKNESS_KINDS)[number];

export interface Weakness {
  kind: WeaknessKind;
  problem: string;
  query: string;
  factIds: string[];
  /** true = the critic relied on its own knowledge: a lead, never a fact. */
  fromMemory: boolean;
}

export interface WeaknessResearch {
  weakness: Weakness;
  newFactIds: string[];
  pages: Array<{ title: string; url: string; status: 'read' | 'too_short' | 'excluded' | 'no_fact' }>;
}

export interface ResearchResult {
  items: WeaknessResearch[];
  facts: Fact[];
  sources: SourceMeta[];
  rejected: Array<{ fait: string; reason: string }>;
}

export interface Plan {
  thesis: string;
  whatChanged: string;
  steps: Array<{ claim: string; factIds: string[] }>;
  weakestStep: number;
  objection: string;
  answer: string;
  unresolved: string[];
  horizon: string;
  scenarios: Array<{ name: string; description: string; thesisHolds: boolean }>;
  tests: Array<{ question: string; by: string }>;
}

export interface CheckIssue {
  block: number;
  sentence: string;
  reason: string;
  detail: string;
}

export interface WriterResult {
  note: string;
  draft: string;
  facts: Fact[];
  sources: SourceMeta[];
  plan: Plan;
  scenarios: ScenarioEstimate[];
  sentenceMap: Array<{ sentence: string; facts: string[]; src: number[] }>;
  dropped: CheckIssue[];
  costUsd: number;
}
