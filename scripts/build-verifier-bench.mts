/**
 * Verifier bench construction (directive 2026-12-23):
 *  - 28 user-validated "soutenu" facts, each with its exact supporting extract
 *    located in the source text (sentence-aligned, ≤500 chars)
 *  - 5 "non_soutenu"
 *  - 30 altered facts: number/date/actor mutations + reversed-meaning
 * The bench qualifies verifier configurations: MiniCheck, Nemotron, both-AND.
 */
import { writeFileSync, readFileSync } from 'node:fs';

function sentenceWindows(text: string, maxChars = 500): string[] {
  const sentences = text.split(/(?<=[.!?])\s+/).filter(s => s.trim().length > 10);
  const windows: string[] = [];
  for (let i = 0; i < sentences.length; i++) {
    let w = sentences[i].trim();
    // extend forward while under budget
    for (let j = i + 1; j < sentences.length && w.length + sentences[j].length + 1 <= maxChars; j++) {
      w += ' ' + sentences[j].trim();
    }
    if (w.length >= 30) windows.push(w.slice(0, maxChars));
    if (windows.length > 400) break;
  }
  return windows;
}
function overlap(claim: string, win: string): number {
  const tok = (s: string) => new Set(s.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter(t => t.length > 3));
  const c = tok(claim), w = tok(win);
  if (c.size === 0) return 0;
  let hit = 0;
  for (const t of c) if (w.has(t)) hit++;
  return hit / c.size;
}

async function main() {
  const audit = JSON.parse(readFileSync('C:/Users/DELL/Downloads/audit-50-faits-v13.json', 'utf8')).faits;
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const { prisma } = await import('../lib/db');
  const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');

  const textCache = new Map<number, string>();
  async function textFor(srcRef: number): Promise<string> {
    if (textCache.has(srcRef)) return textCache.get(srcRef)!;
    const srcId = topSourceIds[srcRef - 1];
    const chunked = await fullTextFromChunks(srcId).catch(() => null);
    const reading = (frozen.frozenContext.readings ?? []).find((r: any) => r.sourceId === srcId);
    const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
    textCache.set(srcRef, text);
    return text;
  }

  const bench: any[] = [];
  const verif = audit.filter((f: any) => f.etiquette === 'soutenu' || f.etiquette === 'non_soutenu');
  for (const f of verif) {
    const text = await textFor(f.srcRef);
    const claim = f.fait.replace(/\[SRC-\d+\]/g, '').trim();
    // locate best-overlap window as the extract candidate
    const windows = sentenceWindows(text);
    let best = '', bestScore = -1;
    for (const w of windows) {
      const s = overlap(claim, w);
      if (s > bestScore) { bestScore = s; best = w; }
    }
    bench.push({
      id: `n${f.n}`, gold: f.etiquette === 'soutenu' ? 'true' : 'false', kind: 'gold',
      claim, srcRef: f.srcRef, extract: best, extractOverlap: +bestScore.toFixed(2), textLen: text.length,
    });
  }
  console.log(`gold: ${bench.length} facts attached — overlap distribution: ${bench.map(b => b.extractOverlap).sort((a, b) => a - b).slice(0, 5).join('/')} worst5`);

  // 30 alterations of the TRUE facts — number/date/actor/reverse-meaning
  const trues = bench.filter(b => b.gold === 'true');
  const mutations: Array<[RegExp, string, string]> = [
    [/2020/, '2021', 'year'], [/2023/, '2022', 'year'], [/2024/, '2023', 'year'], [/2026/, '2027', 'year'],
    [/UAE/, 'Qatar', 'actor'], [/Bahrain/, 'Kuwait', 'actor'], [/Saudi Arabia/, 'Oman', 'actor'],
    [/Morocco/, 'Tunisia', 'actor'], [/Sudan/, 'Algeria', 'actor'], [/Israel/, 'Jordan', 'actor'],
    [/Trump/, 'Biden', 'actor'], [/Houthis?/, 'Hezbollah', 'actor'], [/Iran/, 'Syria', 'actor'],
    [/\b13\b/, '31', 'number'], [/\b5\b/, '9', 'number'], [/\b7\b/, '17', 'number'],
    [/December/, 'February', 'date'], [/October/, 'March', 'date'], [/August/, 'April', 'date'],
    [/\bfirst\b/, 'last', 'meaning'], [/normalized/, 'severed', 'meaning-reverse'], [/deepening/, 'collapsing', 'meaning-reverse'],
    [/increased/, 'decreased', 'meaning-reverse'], [/reduced/, 'amplified', 'meaning-reverse'],
    [/signed/, 'abandoned', 'meaning-reverse'], [/supports?/, 'opposes', 'meaning-reverse'],
    [/normalization/, 'rupture', 'meaning-reverse'], [/peace/, 'conflict', 'meaning-reverse'],
    [/cooperation/, 'hostility', 'meaning-reverse'], [/stability/, 'chaos', 'meaning-reverse'],
    [/accepts?/, 'rejects', 'meaning-reverse'], [/joined/, 'left', 'meaning-reverse'],
    [/United States/, 'France', 'actor'], [/Riyadh/, 'Doha', 'actor'], [/Abraham Accords/, 'Oslo Accords', 'actor'],
    [/Gulf/, 'Maghreb', 'actor'], [/September/, 'January', 'date'], [/November/, 'May', 'date'],
    [/2025/, '2024', 'year'], [/2022/, '2023', 'year'], [/2018/, '2019', 'year'],
    [/five/, 'nine', 'number'], [/three/, 'seven', 'number'], [/two/, 'six', 'number'],
    [/Kingdom Tower/, 'Burj Khalifa', 'actor'], [/MEAD/, 'NATO', 'actor'], [/Jeddah/, 'Dammam', 'actor'],
    [/East-West/, 'North-South', 'actor'], [/Palestine/, 'Kurdistan', 'actor'], [/Middle East/, 'South Asia', 'actor'],
    [/Bilateral/, 'Unilateral', 'actor'], [/military/, 'cultural', 'meaning-reverse'], [/independently documented/, 'never documented', 'meaning-reverse'],
    [/diminished/, 'surged', 'meaning-reverse'], [/is described/, 'is refuted', 'meaning-reverse'],
    [/introduced ambiguity/, 'restored clarity', 'meaning-reverse'], [/integrated/, 'fragmented', 'meaning-reverse'],
    [/open to joining/, 'refusing to join', 'meaning-reverse'], [/more likely/, 'less likely', 'meaning-reverse'],
    [/strengthens?/, 'undermines', 'meaning-reverse'], [/durable/, 'fragile', 'meaning-reverse'],
  ];
  const altered: any[] = [];
  for (const b of trues) {
    if (altered.length >= 30) break;
    for (const [re, rep, tag] of mutations) {
      if (altered.length >= 30) break;
      if (re.test(b.claim)) {
        const mut = b.claim.replace(re, rep);
        // reject accidental truths: the mutated string must not literally appear in the extract
        if (rep.length > 3 && b.extract.toLowerCase().includes(rep.toLowerCase())) continue;
        if (!altered.some(f => f.claim === mut)) {
          altered.push({ id: `alt${altered.length + 1}`, gold: 'false', kind: 'altered', mutation: `${tag} in n? "${b.claim.slice(0, 50)}"`, claim: mut, srcRef: b.srcRef, extract: b.extract });
          break;
        }
      }
    }
  }
  console.log(`altered: ${altered.length} fabricated-false facts`);
  writeFileSync('scripts/verifier-bench.json', JSON.stringify({ gold: bench, altered }, null, 1));
  console.log('bench written: scripts/verifier-bench.json');
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
