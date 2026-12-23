/**
 * Max 100 unique cited facts per note (directive 2026-12-23). Beyond the
 * cap, citations are stripped in order of appearance — the sentence stays
 * as analysis, the citation mark is removed. Volume caps are what pushed
 * the analyst to decorate prose with citations; density over volume.
 */

/** A citation in either form: rendered sup markup (post-render) or literal
 *  [SRC-N]/[SRC-N:Ek] bracket (pre-render). The caps run post-render in
 *  production — before this scanner they only matched literal brackets and
 *  silently counted zero citations on every real artifact. */
const CITATION_RE = /<sup class="cite"><a href="#ref-(\d+)"[^>]*>[^<]*<\/a><\/sup>|\[SRC-(\d+)(?::E\d+)?\]/g;

function scanCitations(html: string): Array<{ n: number; index: number; matchLen: number; window: string }> {
  const out: Array<{ n: number; index: number; matchLen: number; window: string }> = [];
  const re = new RegExp(CITATION_RE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const n = parseInt(m[1] ?? m[2], 10);
    const window = html.slice(Math.max(0, m.index - 220), m.index)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\[SRC-\d+(?::E\d+)?\]/g, '')
      .replace(/\s+/g, ' ')
      .trim().slice(-160).toLowerCase();
    out.push({ n, index: m.index, matchLen: m[0].length, window });
  }
  return out;
}

/** Strip citations by descending index so offsets stay valid. */
function stripIndices(html: string, cites: Array<{ index: number; matchLen: number }>, drop: Set<number>): string {
  const sorted = [...drop].sort((a, b) => b - a);
  let out = html;
  for (const i of sorted) {
    const c = cites[i];
    out = out.slice(0, c.index) + out.slice(c.index + c.matchLen);
  }
  return out;
}

export function enforceCitedFactCap(html: string, maxFacts = 100): { html: string; citedFacts: number; stripped: number } {
  const cites = scanCitations(html);
  const seen = new Set<string>();
  let count = 0;
  const drop = new Set<number>();
  cites.forEach((c, i) => {
    if (!seen.has(c.window)) {
      seen.add(c.window);
      count++;
    }
    if (count > maxFacts) drop.add(i);
  });
  if (drop.size === 0) return { html, citedFacts: count, stripped: 0 };
  return { html: stripIndices(html, cites, drop), citedFacts: count, stripped: drop.size };
}

/**
 * No source carries more than 15% of cited facts (directive 2026-12-23).
 * A podcast episode carried 51 of the v13 facts — concentration that turns
 * one unvetted venue into the backbone of the analysis. Excess citations
 * of an over-represented source are stripped in order of appearance;
 * the sentences remain as analysis.
 */
export function enforceSourceShareCap(html: string, maxShare = 0.15): { html: string; perSource: Record<number, number>; stripped: number } {
  const cites = scanCitations(html);
  // unique citing sentences per source
  const seen = new Set<string>();
  const unique: Array<{ n: number; i: number }> = [];
  cites.forEach((c, i) => {
    const key = c.window + ':' + c.n;
    if (seen.has(key)) return;
    seen.add(key);
    unique.push({ n: c.n, i });
  });
  const total = unique.length;
  if (total === 0) return { html, perSource: {}, stripped: 0 };
  const perSource: Record<number, number> = {};
  for (const u of unique) perSource[u.n] = (perSource[u.n] ?? 0) + 1;
  const cap = Math.max(3, Math.ceil(total * maxShare));
  const overSources = new Set(Object.entries(perSource).filter(([, c]) => c > cap).map(([n]) => parseInt(n, 10)));
  if (overSources.size === 0) return { html, perSource, stripped: 0 };

  // strip excess UNIQUE citing sentences of over-represented sources (all
  // citation occurrences inside those sentences), in order of appearance
  const running: Record<number, number> = {};
  const dropSentences = new Set<string>();
  for (const u of unique) {
    if (!overSources.has(u.n)) continue;
    running[u.n] = (running[u.n] ?? 0) + 1;
    if (running[u.n] > cap) dropSentences.add(cites[u.i].window);
  }
  const drop = new Set<number>();
  cites.forEach((c, i) => {
    if (overSources.has(c.n) && dropSentences.has(c.window)) drop.add(i);
  });
  if (drop.size === 0) return { html, perSource, stripped: 0 };
  return { html: stripIndices(html, cites, drop), perSource, stripped: drop.size };
}
