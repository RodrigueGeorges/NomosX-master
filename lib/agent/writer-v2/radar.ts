import type { QuestionVerification } from '../question-verifiers';
import { WriterStopError } from './run-store';

/** From the radar's topics to questions the engine can start from. Publishes nothing. */
export interface Topic { title: string; summary?: string; source?: string; url?: string; publishedAt?: Date | null; score?: number }
export interface Pick { topic: Topic; reasoning: string; priority: number; researchQuestion?: string; forecastQuestion?: string }

export interface RadarDeps {
  sweep: () => Promise<Topic[]>;
  triage: (topics: Topic[], max: number) => Promise<{ decisions: Pick[]; costUsd: number }>;
  verify: (q: { question: string; topicTitle: string; signalContext: string; candidateForecastQuestion?: string }) => Promise<QuestionVerification>;
  log: (line: string) => void;
}

export interface Subject { question: string; today: string; signal: { title: string; url?: string; source?: string; date?: string; score?: number; why: string } }

const day = (d?: Date | null) => (d instanceof Date && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : undefined);

export async function pickSubjects(deps: RadarDeps, today: string, max: number): Promise<{ subjects: Subject[]; refused: Array<{ title: string; reason: string }>; costUsd: number }> {
  const topics = await deps.sweep();
  if (!topics.length) throw new WriterStopError('the radar brought back no topic');
  const triage = await deps.triage(topics, max * 3);
  // When its model fails, the editor-in-chief picks by source type. That is not a choice.
  if (triage.decisions.some(d => d.reasoning.startsWith('Fallback:'))) throw new WriterStopError('the editor-in-chief was unavailable');
  let costUsd = triage.costUsd;
  const subjects: Subject[] = [];
  const refused: Array<{ title: string; reason: string }> = [];
  for (const { topic, reasoning, researchQuestion, forecastQuestion } of [...triage.decisions].sort((a, b) => b.priority - a.priority)) {
    if (subjects.length >= max) break;
    const date = day(topic.publishedAt);
    // Only what the radar saw. The editor's own reasoning is not evidence that an event exists.
    const signalContext = [topic.summary, topic.source && `Source: ${topic.source}`, date && `Published: ${date}`].filter(Boolean).join('\n');
    const v = await deps.verify({ question: researchQuestion || topic.title, topicTitle: topic.title, signalContext, candidateForecastQuestion: forecastQuestion });
    costUsd += v.costUsd ?? 0;
    if (!v.pass || !v.forecastQuestion) {
      refused.push({ title: topic.title, reason: v.motif ?? 'no question' });
      deps.log(`[radar] refused (${v.motif}): ${topic.title}`);
      continue;
    }
    subjects.push({ question: v.forecastQuestion, today, signal: { title: topic.title, url: topic.url, source: topic.source, date, score: topic.score, why: reasoning } });
    deps.log(`[radar] kept: ${v.forecastQuestion}`);
  }
  return { subjects, refused, costUsd };
}
