import { callLLM } from '@/lib/llm/unified-llm';
import { analystAgentV3 } from '@/lib/agent/analyst-multipass';
import { buildEditorialPlan } from '@/lib/agent/editorial-plan';
import { validateTargetedEditorialPatch } from '@/lib/agent/targeted-editorial-regen';
import { renderPositionFirstBriefHTML } from '@/lib/agent/position-first-renderer';
import { checkRenderedContract } from '@/lib/agent/editorial-contract';
import { extractClaimsChunked } from '@/lib/agent/chain-verification';

jest.mock('@/lib/llm/unified-llm', () => ({ callLLM: jest.fn() }));
const mockedLLM = jest.mocked(callLLM);

const priorClaimLedgerEnv = process.env.NOMOSX_CLAIM_LEDGER;
beforeAll(() => { process.env.NOMOSX_CLAIM_LEDGER = '0'; });
afterAll(() => {
  if (priorClaimLedgerEnv === undefined) delete process.env.NOMOSX_CLAIM_LEDGER;
  else process.env.NOMOSX_CLAIM_LEDGER = priorClaimLedgerEnv;
});
beforeEach(() => mockedLLM.mockReset());
afterEach(() => jest.restoreAllMocks());

const SOURCES = [
  { id: 's1', title: 'Nordic convergence', provider: 'openalex', year: 2024, abstract: 'Nordic states converged on total defence.', qualityScore: 80 },
  { id: 's2', title: 'Finland NATO accession', provider: 'crossref', year: 2024, abstract: 'Finland joined NATO in April 2023.', qualityScore: 75 },
];

const P1 = {
  mechanisms: [{ id: 1, description: 'Nordic states are coordinating total defence [SRC-1]', domain: 'security', crossDomainEffects: 'Budget effects [SRC-1]', sources: ['[SRC-1]'], dataPoints: ['Defence spending rose 12% [SRC-1]'], temporalStatus: 'active_mechanism', trajectoryHint: 'Watch the 2027 budget bill [SRC-1]' }],
  collisions: [],
  dataLandscape: { totalDataPoints: 1, quantitativeFindings: ['Defence spending rose 12% [SRC-1]'], activeDynamics: [], projectionsInLiterature: [] },
};
const P2 = {
  mechanismAssessments: [{ mechanismId: 1, verdict: 'holds', reasoning: 'grounded [SRC-1]', canSupportExtrapolation: true, hostileExpertObjection: 'A budget reversal could break the trajectory [SRC-1]', temporalChain: { anchoredIn: 'present', mechanism: 'coordination', projectsTo: '2027' } }],
  collisionAssessments: [],
  survivingMechanisms: [1],
  strongestChain: { presentFactIds: [1], mechanismIds: [1], projectedFuture: 'Closer defence coordination' },
};
const P3 = {
  title: 'T', throughLine: 'tl', verdict: 'v [SRC-1]', convictionLevel: 'tempered', anchoringBasis: 'ab [SRC-1]',
  causalChain: [], trajectory: { horizon: '12m', state: 's', assumptions: 'a' },
  rejectedAlternatives: [], whatToWatch: { signals: ['2027 budget bill [SRC-1]'], whatWouldChangeMind: 'w', horizonCheck: '2027' },
  evidenceAssessment: { strongestLinks: [], weakestLink: 'w', gaps: [], sourceDiversity: 'd' },
  keyFindings: [],
};
const llmJson = (payload: unknown) => ({ content: JSON.stringify(payload), tokensInput: 10, tokensOutput: 10, costUsd: 0.001 } as any);

describe('editorial plan imposed before analyst pass 3', () => {
  it('emits targeted research requests before pass 3 when an element lacks evidence', async () => {
    const order: string[] = [];
    mockedLLM.mockImplementation(async (args: any) => {
      const prompt = JSON.stringify(args?.messages ?? []);
      const pass = prompt.includes('PASS 1 of 3') ? 'pass1' : prompt.includes('PASS 2 of 3') ? 'pass2' : prompt.includes('PASS 3 of 3') ? 'pass3' : 'other';
      order.push(pass);
      if (pass === 'pass1') return llmJson(P1);
      if (pass === 'pass2') return llmJson(P2);
      if (pass === 'pass3') return llmJson(P3);
      return llmJson({ withinScope: true, violations: [], supported: true });
    });
    const research = jest.fn(async () => {
      order.push('research');
      return { context: '\n[SRC-3] TARGETED evidence', costUsd: 0, queriesRun: ['actor query'] };
    });

    await analystAgentV3('Will Nordic defence coordination deepen?', SOURCES.map(s => ({ ...s })), SOURCES.map(s => ({ sourceId: s.id, claims: ['extracted claim'], confidence: 'medium' })), {
      depth: 'brief',
      prePass3Research: research,
    });

    expect(research).toHaveBeenCalled();
    const requests = research.mock.calls[0][0] as Array<{ element: string; query: string }>;
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0].query.length).toBeGreaterThan(20);
    expect(order.indexOf('research')).toBeGreaterThan(-1);
    expect(order.indexOf('research')).toBeGreaterThan(order.indexOf('pass2'));
    expect(order.indexOf('research')).toBeLessThan(order.indexOf('pass3'));
  });

  it('marks unsupported elements deterministically and keeps evidence refs when present', () => {
    const plan = buildEditorialPlan({ question: 'q', frictionMap: P1 as any, stressTestMap: P2 as any });
    const quantitative = plan.elements.find(e => e.id === 'quantitative_core');
    const actor = plan.elements.find(e => e.id === 'actor_map');
    expect(quantitative?.supported).toBe(true);
    expect(quantitative?.evidenceRefs).toContain('[SRC-1]');
    expect(actor?.supported).toBe(false);
    expect(plan.researchRequests.some(r => r.element === 'actor_map')).toBe(true);
  });
});

function renderInput(analysis: Record<string, any>) {
  return {
    question: 'Will the arrangement hold?',
    classification: { detectedSubject: 'test subject', dimensions: [{ domain: 'test', label: 'Test', angle: 'angle', confidence: 1 }] } as any,
    casting: { team: [] } as any,
    analysis: {
      title: 'Test', verdict: 'The arrangement holds [SRC-1].', throughLine: 'line', convictionLevel: 'tempered', anchoringBasis: 'Anchor [SRC-1].',
      causalChain: [], trajectory: { state: 'Trajectory.', assumptions: 'Assumption.' }, rejectedAlternatives: [],
      whatToWatch: { signals: ['signal one'], whatWouldChangeMind: 'Trigger.', horizonCheck: '2027' },
      evidenceAssessment: { gaps: [] }, keyFindings: [], ...analysis,
    } as any,
    position: {
      headline: 'Test', verdict: 'The arrangement holds.', confidence: 80, confidenceLabel: 'high', inBrief: ['Bottom line paragraph one.', 'Bottom line paragraph two.'],
      scenarios: [{ name: 'Central', probability: '60%', description: 'central', narrative: 'central future', tippingPoint: 'tip' }],
      objections: [], whatChangesMind: [], costUsd: 0,
    } as any,
    sources: [{ title: 'Source', provider: 'test' }],
  };
}

describe('targeted editorial regeneration and rendered contract', () => {
  it('validates only evidence-cited fields and the regenerated actor map passes the rendered contract', () => {
    const patch = validateTargetedEditorialPatch({
      actorMap: [
        { actor: 'Agency', stake: 'Preserve its mandate [SRC-1]', leverage: 'Controls implementation [SRC-1]', position: 'supports', commitment: 'Budgeted through 2027 [SRC-1]' },
        { actor: 'Ministry', stake: 'Avoid litigation [SRC-1]', leverage: 'Can suspend funding [SRC-1]', position: 'ambivalent', commitment: 'Review due in 2027 [SRC-1]' },
        { actor: 'Invented actor', stake: 'No citation', leverage: 'No citation' },
      ],
    }, ['actor_map'], 1);
    expect(patch.actorMap).toHaveLength(2);

    const html = renderPositionFirstBriefHTML(renderInput({ actorMap: patch.actorMap }) as any);
    expect(html).toContain('actor-map-table');
    expect(checkRenderedContract(html).missing).not.toContain('actor_map');
  });

  it('renders the structured base rate in the anchoring block where the contract reads it', () => {
    const patch = validateTargetedEditorialPatch({
      baseRate: { referenceClass: 'comparable treaty implementation episodes', frequency: '7 of 12 episodes', period: '2000-2025', source: '[SRC-1]' },
    }, ['base_rate'], 1);
    expect(patch.baseRate).toBeTruthy();
    const html = renderPositionFirstBriefHTML(renderInput({ baseRate: patch.baseRate }) as any);
    expect(html).toContain('structured-base-rate');
    expect(html).toContain('7 of 12 episodes');
    expect(html.indexOf('structured-base-rate')).toBeGreaterThan(html.indexOf('nx-block anchoring'));
    const anchoring = html.match(/<section class="nx-block anchoring">[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(anchoring).toContain('structured-base-rate');
  });

  it('moves detected subject and dedicated team out of Act I into the colophon', () => {
    const html = renderPositionFirstBriefHTML(renderInput({}) as any);
    const actI = html.match(/<section class="nx-act" data-act="1">[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(actI).not.toContain('detected-subject-block');
    expect(actI).not.toContain('dedicated-team-block');
    expect(html).toContain('production-metadata');
    expect(html.indexOf('production-metadata')).toBeGreaterThan(html.indexOf('references-section'));
  });
});


describe('critic claim extraction coverage', () => {
  it('chunks long analyses instead of verifying only the opening 6000 characters', async () => {
    mockedLLM.mockImplementation(async () => llmJson({ claims: ['A terminal-section claim that must be verified'] }));
    const longAnalysis = `${'opening context. '.repeat(320)}TERMINAL_FACT: the 2027 budget vote is the decisive trigger.`;
    const out = await extractClaimsChunked(longAnalysis, { chunkChars: 1800, overlapChars: 100, maxChunks: 4 });
    expect(out.chunks).toBeGreaterThan(1);
    expect(out.claims).toContain('A terminal-section claim that must be verified');
  });
});
