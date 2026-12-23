/**
 * 30 fabricated false facts (directive: mutate number/date/actor of TRUE
 * facts) — drawn from the full pool of 177 MiniCheck-supported verdicts,
 * not the 15-case sample. Every fabrication must be rejected; acceptance
 * means the verifier pattern-matches instead of verifying.
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  const details = JSON.parse(readFileSync('scripts/remeasure-v2-details.json', 'utf8'));
  const sup = details.filter((x: any) => x.verdict === 'supported' && (x.passageText ?? '').length > 100);
  const mutations: Array<[RegExp, string, string]> = [
    [/2020/, '2021', 'year+1'], [/2023/, '2022', 'year-1'], [/2024/, '2025', 'year+1'], [/2026/, '2025', 'year-1'],
    [/December/, 'February', 'month-swap'], [/October/, 'March', 'month-swap'], [/August/, 'April', 'month-swap'],
    [/\b13\b/, '31', 'number-invert'], [/\b5\b/, '9', 'number-swap'], [/\b7\b/, '17', 'number-swap'],
    [/Houthis?/, 'Hezbollah', 'actor-swap'], [/UAE/, 'Qatar', 'actor-swap'], [/Bahrain/, 'Kuwait', 'actor-swap'],
    [/Saudi Arabia/, 'Oman', 'actor-swap'], [/Sudan/, 'Algeria', 'actor-swap'], [/Morocco/, 'Tunisia', 'actor-swap'],
    [/Iran/, 'Syria', 'actor-swap'], [/Israel/, 'Jordan', 'actor-swap'], [/Trump/, 'Biden', 'actor-swap'],
    [/Riyadh/, 'Jeddah', 'city-swap'], [/G20/, 'G7', 'org-swap'], [/Mearsheimer/, 'Waltz', 'author-swap'],
    [/United States/, 'France', 'actor-swap'], [/Arab League/, 'African Union', 'org-swap'],
  ];
  const fabricated: Array<{ claim: string; document: string; mutation: string }> = [];
  for (const x of sup) {
    if (fabricated.length >= 30) break;
    const claim = x.claim;
    for (const [re, rep, tag] of mutations) {
      if (fabricated.length >= 30) break;
      if (re.test(claim)) {
        const mut = claim.replace(re, rep);
        // skip mutations that accidentally still appear in the passage
        if ((x.passageText ?? '').includes(rep) && rep.length > 3) continue;
        if (!fabricated.some(f => f.claim === mut)) {
          fabricated.push({ claim: mut, document: x.passageText, mutation: `${tag} [${claim.match(re)?.[0]}→${rep}]` });
          break;
        }
      }
    }
  }
  console.log(`fabricated ${fabricated.length} false facts from ${sup.length} supported pool`);
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const results: any[] = [];
  // p_yes lives in raw ("p_yes=0.xxxx") — score is max(p_yes,p_no), the
  // confidence of the predicted label, NOT p_yes (minicheck_check.py:142)
  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };
  // halving retry 4→2→1 — a failed batch NEVER counts as a rejection;
  // pairs that still fail solo are 'unmeasured', excluded from both arms
  async function measureSlice(slice: any[]): Promise<any[]> {
    const mc = await minicheckCheck(slice.map(f => ({ claim: f.claim, document: f.document.slice(0, 1000) })));
    if (mc?.results && mc.results.length === slice.length) return slice.map((f, k) => ({ f, r: mc.results[k] }));
    if (slice.length === 1) return [{ f: slice[0], r: null }];
    const half = Math.ceil(slice.length / 2);
    return [...await measureSlice(slice.slice(0, half)), ...await measureSlice(slice.slice(half))];
  }
  for (let b = 0; b < fabricated.length; b += 4) {
    const slice = fabricated.slice(b, b + 4);
    const measured = await measureSlice(slice);
    for (const { f, r } of measured) {
      results.push({ claim: f.claim.slice(0, 130), mutation: f.mutation, verdict: r ? r.label : 'UNMEASURED', p_yes: pYes(r) });
    }
    console.log(`batch ${Math.floor(b / 4) + 1}/${Math.ceil(fabricated.length / 4)} — ${results.filter(r => r.verdict === 'not_supported').length} rejected / ${results.filter(r => r.verdict === 'supported').length} accepted / ${results.filter(r => r.verdict === 'UNMEASURED').length} unmeasured`);
  }
  const accepted = results.filter(r => r.verdict === 'supported');
  const measured = results.filter(r => r.verdict !== 'UNMEASURED');
  const report = {
    total: results.length,
    measured: measured.length,
    unmeasured: results.length - measured.length,
    rejected: measured.filter(r => r.verdict !== 'supported').length,
    sensitivityRate: measured.length ? +(measured.filter(r => r.verdict !== 'supported').length / measured.length * 100).toFixed(1) : null,
    falseAccepts: accepted,
    all: results,
  };
  writeFileSync('scripts/mc-fabricated-30-report.json', JSON.stringify(report, null, 1));
  console.log(`\nFABRICATION TEST: sensitivity ${report.sensitivityRate}% — ${accepted.length} false accepts`);
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
