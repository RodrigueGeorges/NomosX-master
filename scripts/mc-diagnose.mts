/**
 * Verifier diagnostic (directive 2026-12-23): for the user-audit facts on
 * 1-2-window sources, measure the EXACT document sent, p_yes, verdict —
 * single pair THEN in a batch of 4. A verdict flip between solo and batch
 * is a batching/alignment bug, not a model behavior.
 */
import { writeFileSync, readFileSync } from 'node:fs';

async function main() {
  const audit = JSON.parse(readFileSync('C:/Users/DELL/Downloads/audit-50-faits-v13.json', 'utf8')).faits;
  const frozen = JSON.parse(readFileSync('scripts/v13-frozen-context.json', 'utf8'));
  const topSourceIds: string[] = frozen.frozenContext.topSourceIds ?? [];
  const { prisma } = await import('../lib/db');
  const { fullTextFromChunks } = await import('../lib/agent/minicheck-verification');
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  const pYes = (r: any) => { const m = String(r?.raw ?? '').match(/p_yes=([0-9.]+)/); return m ? parseFloat(m[1]) : null; };

  const targets = [1, 5, 23, 27, 38, 42, 49, 50];
  const report: any[] = [];
  for (const n of targets) {
    const f = audit.find((x: any) => x.n === n);
    const srcId = topSourceIds[f.srcRef - 1];
    const chunked = await fullTextFromChunks(srcId).catch(() => null);
    // fall back to frozen reading text when no chunks (abstract-only sources)
    const reading = (frozen.frozenContext.readings ?? []).find((r: any) => r.sourceId === srcId);
    const text = (chunked && chunked.length > 200) ? chunked : String(reading?.extractedText ?? '');
    const claim = f.fait.replace(/\[SRC-\d+\]/g, '').trim();
    // the document: whole text when short (1-2 windows), capped like production
    const document = text.slice(0, 1000);

    // solo
    const solo = await minicheckCheck([{ claim, document }]);
    const sr = solo?.results?.[0];
    // batch of 4: pad with 3 copies of a neutral pair
    const filler = { claim: 'The sky is blue.', document: 'The sky is blue on a clear day.' };
    const batch = await minicheckCheck([{ claim, document }, filler, { ...filler }, { ...filler }]);
    const br = batch?.results?.[0];
    const entry = {
      n, srcRef: f.srcRef, srcId: srcId.slice(0, 50), textLen: text.length,
      claim: claim.slice(0, 120),
      documentSent: document.slice(0, 700),
      solo: { verdict: sr?.label ?? 'FAIL', p_yes: pYes(sr) },
      batched: { verdict: br?.label ?? 'FAIL', p_yes: pYes(br) },
      flip: (sr?.label ?? 'x') !== (br?.label ?? 'y'),
    };
    report.push(entry);
    console.log(`n${n}: solo ${entry.solo.verdict} p=${entry.solo.p_yes} | batch ${entry.batched.verdict} p=${entry.batched.p_yes} ${entry.flip ? '⟵ FLIP' : ''} (text ${text.length} chars)`);
    writeFileSync('scripts/mc-diagnose-report.json', JSON.stringify(report, null, 1));
  }
  console.log('report written');
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
