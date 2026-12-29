/** v17 Stage B — relevance prefilter + MiniCheck verification of new-source
 *  candidates, then merge with the v16 verified pool into v17 base.
 *  Output: scripts/v17-base.json (v16 pool + verified v17 facts, ids F100+) */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }

async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const mcMod = await imp('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;

const candidates: any[] = JSON.parse(readFileSync('scripts/v17ckpt-a-candidates.json', 'utf8'));
const v16pool: any[] = JSON.parse(readFileSync('scripts/v16-base-full.json', 'utf8'));
const sources = JSON.parse(readFileSync('scripts/v17-sources.json', 'utf8'));

// relevance prefilter: question axes = security architecture + Palestinian diplomacy
const KW = /saudi|israel|abraham|accord|normaliz|palestin|gaza|iran|houthi|yemen|mecca|makkah|defen[cs]e|nuclear|trump|eisenkot|netanyahu|bin salman|mohammed|lebanon|hezbollah|two-state|statehood|jerusalem|west bank|gaza|qatar|uae|emirat|bahrain|morocco|sudan|kuwait|oman|turkey|t[uü]rkiye|pakistan|lebanon|arab league|lebanese|beirut|golan|sinai|egypt|jordan|iraq|syria|lebanon|strait of hormuz|red sea|riyadh|jerusalem|occident|west/i;
const relevant = candidates.filter(c => KW.test(c.fait));
console.log(`candidates ${candidates.length} -> relevant ${relevant.length}`);

// drop pure noise patterns
const noise = /cuba|macron|sheinbaum|diaz-canel|tajani|slovakia|wang yi|bist|stock|hashtag|copyright|sharable|spain|eu statement|african union|port of havana|marco rubio|french president|italian|korean|zaporizh|bangladesh|lebanon.*hezbollah.*calls|unicef|qibya|taiz|sudan.*rpf|eritrea/i;
const kept = relevant.filter(c => !noise.test(c.fait));
console.log(`relevant -> kept ${kept.length}`);

const srcText = (ref: number) => sources.find(s => s.srcRef === ref)?.text ?? '';

let verified: any[] = [];
const rej: any[] = [];
let i = 0;
for (const c of kept) {
  i++;
  const doc = srcText(c.srcRef).slice(0, 12000);
  // verify claim is anchored: extract must appear in source text (normalized)
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ');
  const extractWords = norm(c.extract).split(' ').filter(w => w.length > 3);
  const hitRatio = extractWords.length ? extractWords.filter(w => norm(doc).includes(w)).length / extractWords.length : 0;
  if (hitRatio < 0.5) { rej.push({ ...c, reason: `extract not in source (${(hitRatio * 100) | 0}%)` }); continue; }
  try {
    const r = await minicheckCheck([{ claim: c.fait, document: c.extract.slice(0, 1400) }]);
    const label = r?.results?.[0]?.label;
    if (label === 'supported') {
      verified.push({ ...c, p_yes: r.results[0].p_yes ?? null });
    } else rej.push({ ...c, reason: `minicheck:${label}` });
  } catch (e) { rej.push({ ...c, reason: 'minicheck:error:' + (e as Error).message?.slice(0, 60) }); }
  if (i % 10 === 0) console.log(`  ${i}/${kept.length} verified:${verified.length} rej:${rej.length}`);
}
console.log(`VERIFIED ${verified.length}/${kept.length}`);

// merge: v16 pool + new facts (F100+), dedupe by normalized fait
const seen = new Set(v16pool.map(f => norm(f.faitVerifie ?? f.fait).slice(0, 80)));
let nextId = 100;
const added: any[] = [];
for (const v of verified) {
  const key = norm(v.fait).slice(0, 80);
  if (seen.has(key)) continue;
  seen.add(key);
  added.push({
    id: 'F' + nextId++,
    fait: v.fait,
    extract: v.extract,
    srcRef: 'V' + v.srcRef,
    llmClass: 'fait',
    extractPieces: [v.extract],
    faitVerifie: v.fait,
    context: (v.srcTitle ?? '') + ' (' + (sources.find(s => s.srcRef === v.srcRef)?.year ?? '') + ')',
    p_yes: v.p_yes,
  });
}
const base = [...v16pool, ...added];
writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1));
writeFileSync('scripts/v17ckpt-b-rejections.json', JSON.stringify(rej, null, 1));
console.log(`v17 base: ${base.length} facts (${v16pool.length} v16 + ${added.length} new)`);
process.exit(0);
function norm(s: string) { return s.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' '); }
