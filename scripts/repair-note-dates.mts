/** Surgical note repair (point 3): news sentences must carry the fact's
 *  date, past tense when older than 30 days. Duplicate fact citations are
 *  redundant — keep the first, delete the rest. Every rewritten sentence
 *  re-passes the full verification stack (entities + sense + MiniCheck). */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const fv = await imp('../lib/agent/fact-verifier');
const mcMod = await imp('../lib/quant/minicheck-client');
const scMod = await imp('../lib/agent/sense-control');
const llmMod = await imp('../lib/llm/unified-llm');
const callLLM = llmMod.callLLM;

const note = readFileSync('scripts/v15-note-draft.md', 'utf8');
const base: any[] = JSON.parse(readFileSync('scripts/v15ckpt-b6-final.json', 'utf8'));
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
let cost = 0;

function consecutiveOverlap(sentence: string, extract: string): number {
  const sw = fv.normalizeText(sentence).split(' ');
  const ej = fv.normalizeText(extract).split(' ').join(' ');
  let best = 0;
  const maxN = Math.min(sw.length, 14);
  for (let n = maxN; n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}

async function verifyFull(texte: string, fact: any): Promise<{ pass: boolean; reason?: string }> {
  const overlap = Math.max(consecutiveOverlap(texte, fact.extract), consecutiveOverlap(texte, fact.faitVerifie ?? fact.fait));
  if (overlap > 7) return { pass: false, reason: 'verbatim_overlap' };
  const ec = fv.deterministicEntityCheck(texte, fact.extract, fact.context ?? '');
  if (!ec.pass) return { pass: false, reason: 'entity_mismatch:' + ec.missing.join(',') };
  const sc = await scMod.llmSenseControl(texte, fact.faitVerifie ?? fact.fait);
  if (!sc.pass) return { pass: false, reason: 'sense:' + sc.reason };
  const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: texte, document: doc }]);
  if (r?.results?.[0]?.label !== 'supported') return { pass: false, reason: 'minicheck' };
  return { pass: true };
}

const lines = note.split('\n');
const report: any = { rewritten: [], deletedDuplicates: [], failed: [] };

// 1. duplicate citations — keep first occurrence, delete later ones
const seen = new Set<string>();
const dupeLineIdx = new Set<number>();
lines.forEach((l, i) => {
  const m = l.match(/\[F(\d+)\]/);
  if (!m) return;
  if (seen.has(m[1])) dupeLineIdx.add(i);
  else seen.add(m[1]);
});

// 2. undated news sentences — rewrite with date + past tense, verify
const outLines: string[] = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i];
  if (dupeLineIdx.has(i)) {
    if (l.trim().length > 20) report.deletedDuplicates.push(l.trim().slice(0, 90));
    continue; // drop the duplicated sentence entirely
  }
  const m = l.trim().match(/\[F(\d+)\]/);
  if (!m || l.trim().length < 20) { outLines.push(l); continue; }
  const f = base.find(x => x.id === 'F' + m[1]);
  if (!f) { outLines.push(l); continue; }
  const factDate = (f.fait.match(new RegExp(`\\b(?:${MONTHS})\\s+20\\d{2}\\b`)) ?? f.fait.match(/\b(19|20)\d{2}\b/))?.[0];
  const sentHasDate = new RegExp(`\\b(?:${MONTHS})\\b`).test(l) || /\b(19|20)\d{2}\b/.test(l);
  if (!factDate || sentHasDate) { outLines.push(l); continue; }
  // rewrite with the date — past tense mandated (May 2026 is >30 days old)
  let cur = '';
  let pass = false;
  let reason = '';
  for (let attempt = 0; attempt < 3 && !pass; attempt++) {
    const rw = await callLLM({
      task: 'analysis', temperature: 0.2, maxTokens: 250, maxCostUsd: 0.05, disableThinking: true,
      messages: [
        { role: 'system', content: `Rewrite ONE sentence so it carries its date explicitly and uses past tense. The event happened in ${factDate}. Restitute exactly the same content — no addition, no omission. Max 7 consecutive words shared with the original fact wording. Output ONLY the sentence.` },
        { role: 'user', content: `FACT: ${f.fait}\n\nSENTENCE: ${l.trim().replace(/\s*\[F\d+\]\s*/, '')}\n\n${reason ? 'PREVIOUS ATTEMPT DEFECT: ' + reason + '\n' : ''}Rewritten sentence:` },
      ],
    });
    cost += rw.costUsd ?? 0;
    cur = String(rw.content ?? '').trim().replace(/^["']|["']$/g, '');
    const v = await verifyFull(cur, f);
    pass = v.pass;
    reason = v.reason ?? '';
  }
  if (pass) {
    outLines.push(cur + ' [F' + m[1] + ']');
    report.rewritten.push({ id: 'F' + m[1], before: l.trim().slice(0, 80), after: cur.slice(0, 80) });
    console.log(`rewritten F${m[1]}: ${cur.slice(0, 80)}`);
  } else {
    // the fact is dated, so dating is always possible — but if the stack
    // refuses every rewrite the sentence comes out (directive discipline)
    report.failed.push({ id: 'F' + m[1], sentence: l.trim().slice(0, 80), reason });
    console.log(`FAILED to date F${m[1]} — sentence removed (${reason})`);
  }
  writeFileSync('scripts/date-repair-report.json', JSON.stringify({ ...report, costUsd: cost }, null, 1));
  writeFileSync('scripts/v15-note-draft.md', outLines.join('\n'));
}

writeFileSync('scripts/v15-note-draft.md', outLines.join('\n'));
writeFileSync('scripts/date-repair-report.json', JSON.stringify({ ...report, costUsd: cost }, null, 1));
console.log(`\nrepair complete: ${report.rewritten.length} rewritten, ${report.deletedDuplicates.length} duplicates removed, ${report.failed.length} failed — $${cost.toFixed(4)}`);
process.exit(0);
