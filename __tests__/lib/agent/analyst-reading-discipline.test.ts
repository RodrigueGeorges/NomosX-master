/**
 * Analyst reading discipline (user directive 2026-12-18): the analyst writes
 * only what it has read. Every source in its context must carry an explicit
 * READ-LEVEL marker — FULL-TEXT vs ABSTRACT-ONLY — and the prompt must carry
 * the discipline rules (numbers only from full-text, abstract-level claims
 * only for abstract-only sources, gaps written as limitations).
 */
import fs from 'fs';
import path from 'path';
import { buildSourceContext } from '../../../lib/agent/analyst-multipass';

const fullTextSource = {
  id: 's-full', provider: 'openalex', title: 'Full text study', authors: [],
  abstract: 'An abstract.'.repeat(30),
  fullText: 'The complete text of the paper. '.repeat(50), citationCount: 5, qualityScore: 70,
  year: 2024,
};
const abstractOnlySource = {
  id: 's-abs', provider: 'openalex', title: 'Abstract only study', authors: [],
  abstract: 'A short abstract.', citationCount: 2, qualityScore: 50, year: 2023,
};

describe('buildSourceContext — read-level markers', () => {
  it('marks a full-text source READ-LEVEL: FULL-TEXT', () => {
    const { ctx } = buildSourceContext([fullTextSource], [], 'strategic');
    expect(ctx).toContain('[SRC-1]');
    expect(ctx).toMatch(/READ-LEVEL: FULL-TEXT/);
  });

  it('marks an unread source READ-LEVEL: ABSTRACT-ONLY', () => {
    const { ctx } = buildSourceContext([abstractOnlySource], [], 'strategic');
    expect(ctx).toMatch(/READ-LEVEL: ABSTRACT-ONLY/);
  });

  it('marks each source individually in a mixed corpus', () => {
    const { ctx } = buildSourceContext([fullTextSource, abstractOnlySource], [], 'strategic');
    const src1Block = ctx.split('[SRC-2]')[0];
    const src2Block = '[SRC-2]' + ctx.split('[SRC-2]')[1];
    expect(src1Block).toMatch(/READ-LEVEL: FULL-TEXT/);
    expect(src2Block).toMatch(/READ-LEVEL: ABSTRACT-ONLY/);
  });

  it('a low-confidence reader extraction does not upgrade the marker', () => {
    const readings = [{ sourceId: 's-abs', confidence: 'low', claims: ['x'] }];
    const { ctx } = buildSourceContext([abstractOnlySource], readings, 'strategic');
    expect(ctx).toMatch(/READ-LEVEL: ABSTRACT-ONLY/);
  });
});

describe('analyst prompt — reading discipline rules present', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'lib', 'agent', 'analyst-multipass.ts'), 'utf8');

  it('the discipline block exists in both the multi-pass and repair prompt blocks', () => {
    const occurrences = (src.match(/READING DISCIPLINE \(non-negotiable\)/g) ?? []).length;
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it('restricts numbers/specifics to full-text sources', () => {
    expect(src).toMatch(/Numbers, dates, specific findings, methods and mechanisms come ONLY from sources marked READ-LEVEL: FULL-TEXT/);
  });

  it('requires gaps to be written as explicit limitations, never filled from prior knowledge', () => {
    expect(src).toMatch(/the consulted literature does not specify/);
    expect(src).toMatch(/never fill[ed]? the gap from prior knowledge|never filled from prior knowledge/);
  });
});
