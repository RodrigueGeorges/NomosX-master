/**
 * Three-control verifier tests (directive 2026-12-24):
 *  (a) exact extract presence after normalization — mutated date/number/negation
 *      at START, MIDDLE and END must all fail; typography must never decide
 *  (b) entity check — a fact identical to its extract ALWAYS passes,
 *      including with parenthesized acronyms; substitutions must fail
 */
import { extractPresentInSource, sliceExtractFromSource, sliceExtractPieces, deterministicEntityCheck } from '../../../lib/agent/fact-verifier';

describe('control (a) — exact extract presence', () => {
  const src = 'In August 2024, the Kingdom did not sign the agreement. Trade reached $1.2 billion in 2023.';
  it('accepts a verbatim extract', () => {
    expect(extractPresentInSource('In August 2024, the Kingdom did not sign the agreement.', src)).toBe(true);
  });
  it('rejects a date mutated at START', () => {
    expect(extractPresentInSource('In August 2021, the Kingdom did not sign the agreement.', src)).toBe(false);
  });
  it('rejects a negation removed in the MIDDLE', () => {
    expect(extractPresentInSource('In August 2024, the Kingdom did sign the agreement.', src)).toBe(false);
  });
  it('rejects a number mutated at END', () => {
    expect(extractPresentInSource('Trade reached $1.3 billion in 2023.', src)).toBe(false);
    expect(extractPresentInSource('Trade reached $1.2 billion in 2021.', src)).toBe(false);
  });
  it('typography never decides: U+2011 hyphen, double-hyphen dashes, quote styles', () => {
    const srcDash = 'the UAE\u2011led initiative — announced Monday — uses \u2018special\u2019 quotes.';
    expect(extractPresentInSource('the UAE-led initiative', srcDash)).toBe(true);
    expect(extractPresentInSource('initiative -- announced Monday -- uses', srcDash)).toBe(true);
    expect(extractPresentInSource('uses "special" quotes', srcDash)).toBe(true);
  });
  it('rejects close-but-different content', () => {
    expect(extractPresentInSource('In August 2024, the Kingdom did not sign the treaty.', src)).toBe(false);
  });
  it('slices the source own text rather than the LLM copy', () => {
    const sliced = sliceExtractFromSource('in august 2024, the kingdom did not sign the agreement', src);
    expect(sliced).not.toBeNull();
    expect(src.includes(sliced!)).toBe(true);
  });
  it('two-piece extract: contiguous mismatch is null, pieces located separately', () => {
    const srcTwo = 'Riyadh signed the framework in 2020. Several other clauses followed. Bahrain acceded the same year.';
    expect(sliceExtractFromSource('Riyadh signed the framework in 2020. Bahrain acceded the same year.', srcTwo)).toBeNull();
    const pieces = sliceExtractPieces('Riyadh signed the framework in 2020. Bahrain acceded the same year.', srcTwo);
    expect(pieces).not.toBeNull();
    expect(pieces!.length).toBe(2);
  });
});

describe('control (b) — entity check', () => {
  it('a fact identical to its extract always passes — plain', () => {
    const x = 'In August 2024, trade reached $1.2 billion between Israel and the UAE.';
    expect(deterministicEntityCheck(x, x).pass).toBe(true);
  });
  it('a fact identical to its extract always passes — parenthesized acronym', () => {
    const x = 'The Palestinian Authority (PA) rejected the framework in 2020.';
    expect(deterministicEntityCheck(x, x).pass).toBe(true);
  });
  it('a fact identical to its extract always passes — parenthesized list', () => {
    const x = 'The Gulf Cooperation Council (Saudi Arabia, Kuwait, Bahrain) met in Jeddah in June 2024.';
    expect(deterministicEntityCheck(x, x).pass).toBe(true);
  });
  it('actor substitution is blocked', () => {
    const r = deterministicEntityCheck('Oman signed the framework in 2020.', 'The UAE signed the framework in 2020.');
    expect(r.pass).toBe(false);
    expect(r.missing).toContain('Oman');
  });
  it('date substitution is blocked', () => {
    const r = deterministicEntityCheck('The UAE signed the framework in October 2022.', 'The UAE signed the framework in September 2020.');
    expect(r.pass).toBe(false);
    expect(r.missing.some(m => m.includes('2022'))).toBe(true);
  });
  it('preceding-sentence context rescues attribution', () => {
    const r = deterministicEntityCheck('Donald Trump announced the decision in 2024.', 'announced the decision in 2024.', 'Donald Trump spoke on Sunday.');
    expect(r.pass).toBe(true);
  });
});
