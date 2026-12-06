import { renderPositionFirstBriefHTML } from '@/lib/agent/position-first-renderer';

function input() {
  const longA = 'Institutional default holds: no public suspension or termination of deportation-support arrangements';
  const longB = 'Normative rupture: a dated public agency statement suspending or terminating such an arrangement';
  return {
    question: 'Will the arrangement hold?',
    classification: { detectedSubject: 'test subject', dimensions: [{ domain: 'test', label: 'Test', angle: 'angle', confidence: 1 }] } as any,
    casting: { team: [] } as any,
    analysis: {
      title: 'Test',
      verdict: 'The arrangement holds [SRC-1].',
      anchoringBasis: 'Anchor [SRC-1].',
      causalChain: [],
      trajectory: { state: 'Trajectory.', assumptions: 'Assumption.' },
      rejectedAlternatives: [],
      whatToWatch: { signals: [], whatWouldChangeMind: 'Trigger.', horizonCheck: '2027' },
      evidenceAssessment: { gaps: [] },
      keyFindings: [],
    } as any,
    position: {
      headline: 'Test', verdict: 'The arrangement holds.', confidence: 80, confidenceLabel: 'high',
      scenarios: [
        { name: 'Central', probability: '60%', description: 'central', narrative: 'central future' },
        {
          name: 'Alt', probability: '20%', description: 'alternative', narrative: 'alternative future',
          keyDrivers: ['driver one', 'driver two', 'driver three'], blockers: ['blocker'],
          uncertaintyDrivers: ['uncertainty'], crossImpact: 'cross impact', signals: ['s1', 's2', 's3'],
          tippingPoint: 'tip', axisPosition: `${longA} × ${longB}`,
        },
      ],
      objections: [], whatChangesMind: [], costUsd: 0,
      prospectiveFramework: {
        horizon: '2027', criticalUncertainties: [
          { name: 'Agency conduct', poleA: longA, poleB: longB },
          { name: 'Courts', poleA: 'Judicial closure: courts refuse review', poleB: 'Judicial re-entry: courts review' },
        ],
      },
    } as any,
    sources: [{ title: 'Source', provider: 'test' }],
  };
}

describe('position-first renderer editorial compression', () => {
  it('uses compact matrix cell labels instead of repeating full axis formulations four times', () => {
    const html = renderPositionFirstBriefHTML(input());
    expect(html).toContain('Institutional default holds × Judicial closure');
    expect(html.match(/no public suspension or termination of deportation-support arrangements/g)?.length ?? 0).toBeLessThanOrEqual(3);
  });

  it('keeps alternative scenario cards discriminating instead of repeating every framework field', () => {
    const html = renderPositionFirstBriefHTML(input());
    expect(html).toContain('driver one');
    expect(html).toContain('driver two');
    expect(html).not.toContain('driver three');
    expect(html).not.toContain('blocker');
    expect(html).not.toContain('What makes this uncertain');
    expect(html).not.toContain('cross impact');
    const scenariosBlock = html.match(/<section class="nx-block scenarios-block">[\s\S]*?<\/section>/)?.[0] ?? '';
    expect(scenariosBlock).not.toContain('s3');
  });
});

describe('editorial position 2026-12-06 — divergence and conditional signals', () => {
  it('shows the signed divergence from the market next to the probability', () => {
    const html = renderPositionFirstBriefHTML({ ...input(), keyFigures: { probability: 0.12, marketAvgProbability: 0.3, marketCount: 2 } } as any);
    expect(html).toContain('Market odds 30%');
    expect(html).toContain('NomosX vs market −18 pts');
  });

  it('renders conditional signals as decision triggers, and drops malformed ones', () => {
    const base = input();
    (base.analysis as any).whatToWatch.conditional = [
      { signal: 'UNHCR board votes to suspend funding by June 2027', pIfObserved: 0.72 },
      { signal: 'x', pIfObserved: 0.5 },
      { signal: 'Rwanda budget line renewed for 2027', pIfObserved: 1.7 },
    ];
    const html = renderPositionFirstBriefHTML(base as any);
    expect(html).toContain('If UNHCR board votes to suspend funding by June 2027 → <strong data-no-cite>72%</strong>');
    expect((html.match(/class="conditional-signal"/g) ?? []).length).toBe(1);
  });
});
