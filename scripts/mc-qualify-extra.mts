/**
 * MiniCheck qualification extras (directive 2026-12-23 point 3):
 *  A. 30 fabricated false facts (mutated number/date/actor of true facts)
 *     — every one should be rejected; acceptance = insensitivity.
 *  B. Kingdom Tower + "new government" replay: for each passage, the exact
 *     document sent, p_yes and the verdict — explains the rejections.
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

async function mcCheck(pairs: Array<{ claim: string; document: string }>) {
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  return minicheckCheck(pairs);
}

async function main() {
  const report: any = { fabricated: [], replay: [] };
  const candidates = JSON.parse(require('fs').readFileSync('scripts/qualification-candidates.json', 'utf8'));

  // ── A. 30 fabrications: mutate gold-supported facts, same passage ──
  const TRUE_FACTS: Array<{ orig: string; mut: (s: string) => string; srcIdx: number }> = [];
  const mutations: Array<[RegExp, string, string]> = [
    [/2020/, '2021', 'year+1'],
    [/2023/, '2022', 'year-1'],
    [/December 9/, 'December 19', 'date+10'],
    [/13 people/, '31 people', 'number-swap'],
    [/Houthis/, 'Hezbollah', 'actor-swap'],
    [/UAE/, 'Qatar', 'actor-swap'],
    [/Bahrain/, 'Kuwait', 'actor-swap'],
    [/Saudi Arabia/, 'Oman', 'actor-swap'],
    [/Sudan/, 'Algeria', 'actor-swap'],
    [/Morocco/, 'Tunisia', 'actor-swap'],
    [/October 7/, 'October 17', 'date-swap'],
    [/G20/, 'G7', 'org-swap'],
    [/Iran/, 'Syria', 'actor-swap'],
    [/Riyadh/, 'Jeddah', 'city-swap'],
    [/2024/, '2025', 'year+1'],
  ];
  // build 30 fabricated cases: every mutation that applies to any
  // gold-supported fact — numbers, dates, actors — until 30 distinct cases
  const goldSup2 = candidates.supported.filter((_: any, i: number) => ![4, 8, 13].includes(i));
  const fabricated: Array<{ claim: string; document: string; mutation: string; origClaim: string }> = [];
  for (const x of goldSup2) {
    for (const [re, rep, tag] of mutations) {
      if (fabricated.length >= 30) break;
      if (re.test(x.claim)) {
        const mutClaim = x.claim.replace(re, rep);
        if (!fabricated.some(f => f.claim === mutClaim)) {
          fabricated.push({ claim: mutClaim, document: x.passage ?? '', mutation: `${tag} in "${x.claim.slice(0, 60)}"`, origClaim: x.claim });
        }
      }
    }
    if (fabricated.length >= 30) break;
  }
  // still short? compose double mutations (year AND actor)
  if (fabricated.length < 30) {
    for (const x of goldSup2) {
      for (const [re1, rep1, tag1] of mutations) {
        for (const [re2, rep2, tag2] of mutations) {
          if (fabricated.length >= 30) break;
          if (tag1 === tag2) continue;
          if (re1.test(x.claim) && re2.test(x.claim)) {
            const mutClaim = x.claim.replace(re1, rep1).replace(re2, rep2);
            if (!fabricated.some(f => f.claim === mutClaim)) {
              fabricated.push({ claim: mutClaim, document: x.passage ?? '', mutation: `${tag1}+${tag2}`, origClaim: x.claim });
            }
          }
        }
      }
      if (fabricated.length >= 30) break;
    }
  }
  console.log(`fabricated ${fabricated.length} false facts`);
  const fabResults: any[] = [];
  for (let b = 0; b < fabricated.length; b += 4) {
    const slice = fabricated.slice(b, b + 4);
    const mc = await mcCheck(slice.map(f => ({ claim: f.claim, document: f.document })));
    slice.forEach((f, k) => {
      const r = mc?.results?.[k];
      fabResults.push({ claim: f.claim.slice(0, 120), mutation: f.mutation, verdict: r?.label ?? 'BATCH-FAIL', score: r?.score });
    });
    console.log(`fabricated batch ${Math.floor(b / 4) + 1}/${Math.ceil(fabricated.length / 4)} done`);
  }
  const accepted = fabResults.filter(r => r.verdict === 'supported');
  report.fabricated = {
    total: fabResults.length,
    rejected: fabResults.filter(r => r.verdict !== 'supported').length,
    accepted: accepted.length,
    sensitivityRate: fabResults.length ? +(fabResults.filter(r => r.verdict !== 'supported').length / fabResults.length * 100).toFixed(1) : 0,
    falseAccepts: accepted,
    all: fabResults,
  };
  console.log(`FABRICATION TEST: ${report.fabricated.rejected}/${fabResults.length} rejected — sensitivity ${report.fabricated.sensitivityRate}%`);

  // ── B. Kingdom Tower + new-government per-passage replay ──
  const { prisma } = await import('../lib/db');
  const frozen = JSON.parse(require('fs').readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const fc = frozen.frozenContext;
  const topSourceIds: string[] = fc.topSourceIds ?? [];
  // SRC-2 = index 1
  const src2id = topSourceIds[1];
  const rows = await prisma.sourceChunk.findMany({ where: { sourceId: src2id }, orderBy: { chunkIndex: 'asc' }, select: { content: true } });
  const src2text = rows.map((r: any) => r.content).join('\n');
  console.log(`SRC-2 (${src2id}) full text: ${src2text.length} chars`);

  const { topPassages } = await import('../lib/agent/passage-retrieval');
  const cases = [
    { name: 'kingdom-tower', claim: 'Houthi projectiles struck Riyadh\'s Kingdom Tower on December 9.' },
    { name: 'new-government', claim: 'Israel\'s new government rejects the route toward Palestinian statehood.' },
  ];
  for (const c of cases) {
    const passages = await topPassages(src2text, c.claim, { maxPassages: 3, maxChars: 1000 });
    const replayEntry: any = { name: c.name, claim: c.claim, passages: [] };
    for (let pi = 0; pi < passages.length; pi++) {
      const p = passages[pi];
      const mc = await mcCheck([{ claim: c.claim, document: p.text }]);
      const r = mc?.results?.[0];
      replayEntry.passages.push({
        rank: pi + 1,
        approxOffset: p.approxOffset,
        lexical: +p.lexical.toFixed(3),
        semantic: +p.semantic.toFixed(3),
        documentSent: p.text,
        p_yes: r?.score ?? null,
        verdict: r?.label ?? 'FAIL',
      });
      console.log(`${c.name} passage ${pi + 1}: verdict ${r?.label} p_yes ${r?.score} offset ${p.approxOffset}`);
    }
    // also verify against the KNOWN supporting window (diagnostic): locate the support sentence
    const supportProbe = c.name === 'kingdom-tower' ? 'struck Riyadh' : 'still rejects';
    const at = src2text.indexOf(supportProbe);
    if (at >= 0) {
      const win = src2text.slice(Math.max(0, at - 300), at + 500);
      const mc = await mcCheck([{ claim: c.claim, document: win }]);
      replayEntry.knownSupportWindow = { offset: at, documentSent: win, p_yes: mc?.results?.[0]?.score ?? null, verdict: mc?.results?.[0]?.label ?? 'FAIL' };
      console.log(`${c.name} KNOWN-SUPPORT window: verdict ${mc?.results?.[0]?.label} p_yes ${mc?.results?.[0]?.score}`);
    } else {
      replayEntry.knownSupportWindow = null;
      console.log(`${c.name}: support probe '${supportProbe}' NOT FOUND in SRC-2 full text`);
    }
    report.replay.push(replayEntry);
  }

  writeFileSync('scripts/mc-qualify-extra-report.json', JSON.stringify(report, null, 1));
  console.log('report written');
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
