import { htmlToProse } from '@/lib/agent/binary-criteria-judge';
import { countEditorialWordsHtml, countWordsHtml } from '@/lib/agent/inquiry-funnel-utils';

describe('binary criteria judge prose extraction', () => {
  it('keeps end-of-document watch/recommendation content instead of head-only truncation', () => {
    const filler = `<p>${'filler context '.repeat(5000)}</p>`;
    const html = `<html><head><style>rgba(1,2,3,0.4)</style></head><body>${filler}<section class="nx-block what-to-watch"><p>Signals to Watch: dated indicator before 2027.</p></section><section class="nx-block recommendations"><p>Policymakers must act now.</p></section><section class="references-section"><h2>Sources</h2><p>Authority source title</p></section></body></html>`;
    const prose = htmlToProse(html);
    expect(prose).toContain('Signals to Watch');
    expect(prose).toContain('Policymakers must act now');
    expect(prose).toContain('BIBLIOGRAPHY EXCERPT');
    expect(prose).not.toContain('rgba(1,2,3');
  });
});

describe('editorial word count', () => {
  it('excludes invisible head/style/script and evidence apparatus from the prose cap', () => {
    const html = `<html><head><style>many hidden css words</style></head><body><p>one two three</p><section class="references-section"><p>ten reference words here</p></section><section class="nx-computed-exhibit"><p>computed appendix words</p></section><section class="nx-block trace"><p>machine trace words</p></section><section class="nx-block methodology-note"><p>methodological appendix words</p></section></body></html>`;
    expect(countWordsHtml(html)).toBeGreaterThan(countEditorialWordsHtml(html));
    expect(countEditorialWordsHtml(html)).toBe(3);
  });
});
