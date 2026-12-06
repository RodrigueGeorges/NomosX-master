/**
 * Length compressor regression tests — the live Radar run failed because
 * stylesheet rgba() values and HTML entities were treated as numeric claims,
 * while whole-document compression either copied the note or truncated away
 * the decision layer. Compression is therefore section-wise: fixed editorial
 * structure is never sent to the model.
 */

jest.mock('@/lib/llm/unified-llm', () => ({ callLLM: jest.fn() }));

import { compressForLength } from '@/lib/agent/compressor';
import { callLLM } from '@/lib/llm/unified-llm';

const llmMock = callLLM as jest.Mock;

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i % 37}`).join(' ');
const centralBlock = `<section class="nx-block central-scenario"><h3>Central scenario</h3><p>Probability 60% by 2027-12-31. <sup class="cite"><a href="#ref-1" data-evidence="E1">1</a></sup></p></section>`;
const decisionBlocks = `<section class="nx-block what-to-watch"><p>Watch the trigger.</p></section><section class="nx-block recommendations"><p>Decision-makers should act.</p></section><section class="nx-block objections"><p>The objection is addressed.</p></section>`;
const evidenceSection = (wordCount = 3900) =>
  `<section class="nx-block evidence-assessment"><p>Secondary example with a droppable figure of 123. ${words(wordCount)} <sup class="cite"><a href="#ref-2">2</a></sup></p></section>`;

function longHtml() {
  return `<!DOCTYPE html><html><head><title>T</title><style>:root{--x:rgba(240, 240, 250, 0.62);--y:#000000}&#039;</style></head><body>` +
    centralBlock + decisionBlocks + evidenceSection() +
    `<section class="references-section"><h2>Sources</h2><p>2026 reference words rgba(1,2,3,0.4)</p></section>` +
    `</body></html>`;
}

function mockSectionReplacement(replacement: string) {
  llmMock.mockImplementation(async (req: any) => {
    const prompt = req.messages[1].content as string;
    const id = prompt.match(/SECTION (s\d+) class="nx-block evidence-assessment"/)?.[1];
    expect(id).toBeTruthy();
    return { content: JSON.stringify({ sections: { [id!]: replacement } }), costUsd: 0.01 };
  });
}

describe('compressForLength', () => {
  beforeEach(() => jest.clearAllMocks());

  it('compresses only editable sections, masks apparatus, and restores it verbatim', async () => {
    llmMock.mockImplementation(async (req: any) => {
      const prompt = req.messages[1].content as string;
      expect(prompt).not.toContain('rgba(240');
      expect(prompt).not.toContain('2026 reference words');
      expect(prompt).not.toContain('central-scenario');
      expect(prompt).not.toContain('what-to-watch');
      expect(prompt).toContain('SECTION');
      expect(prompt).toContain('nx-block evidence-assessment');
      expect(prompt).toContain('≤ 2800 words');
      expect(prompt).toContain('word_budget=');
      const id = prompt.match(/SECTION (s\d+) class="nx-block evidence-assessment"/)?.[1];
      return { content: JSON.stringify({ sections: { [id!]: evidenceSection(650) } }), costUsd: 0.01 };
    });

    const res = await compressForLength(longHtml());
    expect(res.changed).toBe(true);
    expect(res.afterWords).toBeLessThanOrEqual(3500);
    expect(res.costUsd).toBe(0.01);
    expect(res.html).toContain('rgba(240, 240, 250, 0.62)');
    expect(res.html).toContain('2026 reference words');
    expect(res.html).toContain('Probability 60% by 2027-12-31');
    expect(res.html).toContain('Decision-makers should act.');
  });

  it('rejects an invented or altered number instead of silently degrading evidence', async () => {
    mockSectionReplacement(evidenceSection(650).replace('</p>', ' An invented 61% figure appears.</p>'));
    const res = await compressForLength(longHtml());
    expect(res.changed).toBe(false);
    expect(res.reason).toMatch(/invented|altered/);
    expect(res.costUsd).toBe(0.01);
  });

  it('rejects output that remains above the hard publication cap', async () => {
    mockSectionReplacement(evidenceSection(3600));
    const res = await compressForLength(longHtml());
    expect(res.changed).toBe(false);
    expect(res.reason).toContain('still over cap');
  });

  it('never exposes the fixed decision layer to the compressor', async () => {
    llmMock.mockImplementation(async (req: any) => {
      const prompt = req.messages[1].content as string;
      expect(prompt).not.toContain('Decision-makers should act.');
      expect(prompt).not.toContain('The objection is addressed.');
      const id = prompt.match(/SECTION (s\d+) class="nx-block evidence-assessment"/)?.[1];
      return { content: JSON.stringify({ sections: { [id!]: evidenceSection(650) } }), costUsd: 0.01 };
    });
    const res = await compressForLength(longHtml());
    expect(res.changed).toBe(true);
    expect(res.html).toContain('nx-block recommendations');
    expect(res.html).toContain('nx-block objections');
  });

  it('rejects losing enough distinct citation anchors to breach the retention floor', async () => {
    mockSectionReplacement(evidenceSection(650).replace(/<sup class="cite">[\s\S]*?<\/sup>/g, ''));
    const res = await compressForLength(longHtml());
    expect(res.changed).toBe(false);
    expect(res.reason).toMatch(/citation|retention/);
  });
});

describe('canonicalNumber (reformatting is not invention)', () => {
  it('maps spelling variants of one figure to one token', () => {
    const { canonicalNumber } = jest.requireActual('@/lib/agent/compressor') as typeof import('@/lib/agent/compressor');
    expect(canonicalNumber('12 %')).toBe('12%');
    expect(canonicalNumber('12.0%')).toBe('12%');
    expect(canonicalNumber('40 per cent')).toBe('40%');
    expect(canonicalNumber('1,200')).toBe('1200');
    expect(canonicalNumber('3.5 million')).toBe('3.5 million');
    expect(canonicalNumber('2025')).toBe('2025');
  });
});
