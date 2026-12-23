/**
 * Tuning harness for the factuality filter on the user's 50 hand labels.
 * Target: ≥12/14 pas_un_fait removed, ≤2/28 soutenu lost.
 */
import { readFileSync, writeFileSync } from 'node:fs';

async function main() {
  const audit = JSON.parse(readFileSync('C:/Users/DELL/Downloads/audit-50-faits-v13.json', 'utf8'));
  const items: Array<{ id: string | number; claim: string; label: string }> = [];
  const walk = (x: any) => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (x && typeof x === 'object') {
      if ((x.claim || x.fait || x.text) && (x.label || x.etiquette || x.verdict)) {
        items.push({
          id: x.id ?? x.n ?? items.length + 1,
          claim: String(x.claim ?? x.fait ?? x.text).replace(/(\s*\[SRC-\d+(:\w+)?\])+\.?\s*$/, '').trim(),
          label: String(x.label ?? x.etiquette ?? x.verdict).toLowerCase(),
        });
      }
      Object.values(x).forEach(walk);
    }
  };
  walk(audit);
  console.log(`loaded ${items.length} labeled facts`);
  if (items.length === 0) { console.log('STRUCTURE:', JSON.stringify(audit).slice(0, 600)); process.exit(1); }

  const { filterFactuality, deterministicFactualityCheck } = await import('../lib/agent/factuality-filter');

  // Stage 1 only first — deterministic rules visible independently
  const det = items.map(it => ({ ...it, det: deterministicFactualityCheck(it.claim) }));
  const detStats = {
    pasUnFait_removed: det.filter(d => d.label === 'pas_un_fait' && !d.det.pass).length,
    pasUnFait_total: det.filter(d => d.label === 'pas_un_fait').length,
    soutenu_lost: det.filter(d => d.label === 'soutenu' && !d.det.pass).length,
    soutenu_total: det.filter(d => d.label === 'soutenu').length,
  };
  console.log('STAGE-1 deterministic:', JSON.stringify(detStats));

  // Full pipeline with Nemotron classification
  const full = await filterFactuality(items.map(it => it.claim), { label: '[tune]' });
  const rows = items.map((it, i) => ({ ...it, decision: full[i] }));
  const stats = {
    pasUnFait_removed: rows.filter(r => r.label === 'pas_un_fait' && !r.decision.pass).length,
    pasUnFait_total: rows.filter(r => r.label === 'pas_un_fait').length,
    soutenu_lost: rows.filter(r => r.label === 'soutenu' && !r.decision.pass).length,
    soutenu_total: rows.filter(r => r.label === 'soutenu').length,
    target_met: false,
  };
  stats.target_met = stats.pasUnFait_removed >= 12 && stats.soutenu_lost <= 2;
  writeFileSync('scripts/factuality-tuning.json', JSON.stringify({ stats, rows }, null, 1));
  console.log('FULL PIPELINE:', JSON.stringify(stats, null, 1));
  console.log('pas_un_fait survivors (should be ≤2):');
  rows.filter(r => r.label === 'pas_un_fait' && r.decision.pass).forEach(r => console.log(`  n${r.id}: ${r.claim.slice(0, 100)}`));
  console.log('soutenu lost (should be ≤2):');
  rows.filter(r => r.label === 'soutenu' && !r.decision.pass).forEach(r => console.log(`  n${r.id}: ${r.decision.reason}: ${r.claim.slice(0, 100)}`));
  process.exit(0);
}
main().catch(e => { console.error('fatal:', e); process.exit(1); });
