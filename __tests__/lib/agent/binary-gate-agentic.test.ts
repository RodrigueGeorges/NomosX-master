/**
 * Prod 2026-11-30: both complete runs carried a 3-vote / 3-family question
 * ballot and were still reported swarm-unhealthy — the health input lacked
 * the agentic question ballot (link 0) and the binary gate demanded the card
 * swarm's 8 ballots from 3 agentic forecasters.
 */
import { evaluateBinaryGate } from '@/lib/agent/binary-gate';
import { assessSwarmHealth, type LinkForecast } from '@/lib/agent/swarm-forecaster';

const swarm = (input: Parameters<typeof evaluateBinaryGate>[0]) =>
  evaluateBinaryGate(input).find(c => c.id === 'swarm_healthy')!;

describe('swarm_healthy participation floor follows the forecaster mode', () => {
  const votes = { valid: 3, families: 3, converged: true };

  it('card-swarm default still needs 8 ballots per link', () => {
    expect(swarm({ swarmVotes: votes }).passed).toBe(false);
    expect(swarm({ swarmVotes: { ...votes, valid: 8 } }).passed).toBe(true);
  });

  it('agentic floor (2) accepts 3 forecasters across 3 families', () => {
    expect(swarm({ swarmVotes: votes, swarmMinValidVotes: 2 }).passed).toBe(true);
  });

  it('agentic floor still fails thin, single-family or unconverged votes', () => {
    expect(swarm({ swarmVotes: { ...votes, valid: 1 }, swarmMinValidVotes: 2 }).passed).toBe(false);
    expect(swarm({ swarmVotes: { ...votes, families: 1 }, swarmMinValidVotes: 2 }).passed).toBe(false);
    expect(swarm({ swarmVotes: { ...votes, converged: false }, swarmMinValidVotes: 2 }).passed).toBe(false);
    expect(swarm({ swarmMinValidVotes: 2 }).passed).toBe(false);
  });
});

describe('health check with the agentic question ballot', () => {
  const question: LinkForecast = {
    linkId: 0, claim: 'RESOLUTION OF THE ASKED QUESTION', probability: 0.05,
    variance: 0, iqr: 0.13, validVotes: 3, families: 3, contested: false,
  };
  const agentic = { minVotesPerLink: 2, minFamilies: 2 };

  it('reports "link 0: no forecast" when the ballot row is missing (the bug)', () => {
    expect(assessSwarmHealth([], [0], agentic).issues).toEqual(['link 0: no forecast']);
  });

  it('is healthy once the question ballot is part of the health input', () => {
    expect(assessSwarmHealth([question], [0], agentic).healthy).toBe(true);
  });
});
