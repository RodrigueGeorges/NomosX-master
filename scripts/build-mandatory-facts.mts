try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const mcMod = await imp('../lib/quant/minicheck-client');
import { readFileSync, writeFileSync } from 'fs';
const sources: any[] = JSON.parse(readFileSync('scripts/v14ckpt-sources.json', 'utf8'));
const s2 = sources.find(s => s.srcRef === 2);
const t = s2.text;
// slice exact extracts from source
function sliceExact(anchorRe: RegExp): string | null {
  const m = t.match(anchorRe);
  if (!m) return null;
  return m[0].replace(/\s+/g, ' ').trim();
}
const candidates = [
  {
    id: 'F60',
    fait: "In December 2026, Saudi Arabia tied normalization with Israel to a route toward Palestinian statehood that Israel's new government still rejected",
    extractRe: /Riyadh's terms are unchanged:[^.]+\.[^.]+\./,
    context: 'Arab states-Israel normalization. Published December 2026.',
  },
  {
    id: 'F61',
    fait: 'On December 9, 2026, a projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh and injured 13 people',
    extractRe: /A day earlier, on Dec\. 9[^&]+&mdash;[^&]+&mdash;/,
    context: 'G20 summit coverage. Published December 2026.',
  },
  {
    id: 'F62',
    fait: 'In December 2026, Trump stopped short of publicly confirming reports that Washington would hold up final implementation of the civil nuclear cooperation deal unless Riyadh joined the Abraham Accords',
    extractRe: /Trump stopped short of publicly confirming reports[^.]+Abraham Accords\./,
    context: 'Trump-Saudi meeting coverage. Published December 2026.',
  },
];
const out: any[] = [];
for (const c of candidates) {
  const raw = sliceExact(c.extractRe);
  if (!raw) { console.log(c.id, 'EXTRACT NOT FOUND'); continue; }
  const extract = raw.replace(/&mdash;/g, '—').replace(/\s+/g, ' ').trim();
  const doc = `${c.context} ${extract}`.slice(0, 1400);
  const r = await mcMod.minicheckCheck([{ claim: c.fait, document: doc }]);
  const label = r?.results?.[0]?.label;
  console.log(c.id, '| minicheck:', label, '| extract:', extract.slice(0, 120));
  out.push({ id: c.id, fait: c.fait, faitVerifie: c.fait, extract, context: c.context, srcRef: 2, minicheck: label, weak: false });
}
writeFileSync('scripts/v16-mandatory-facts.json', JSON.stringify(out, null, 1));
process.exit(0);
