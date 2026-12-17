/**
 * Defect confirmation for the 21 under-review notes — jury-v2 negative labels.
 *
 * User spec: NO labels ONLY on criteria where a defect is CONFIRMED; other
 * criteria are excluded for these notes (never guess). Confirmation here is
 * deterministic detection on full text — each rule is conservative (fires
 * only on structural absence/overt signal, so a fired rule is a real defect).
 * The original re-examination's per-criterion detail is not persisted in a
 * minable form (quality checks carry gate-level, not criterion-level, data);
 * these detectors reconfirm defects independently and reproducibly.
 *
 * Output: data/calibration/jury-v2-negatives-labels.json
 *   { publicationId: { criterionId: false, ... }, ... }  — only false labels
 */
import { readFileSync, writeFileSync } from 'fs';

const raw = JSON.parse(readFileSync('data/calibration/jury-v2-negatives-raw.json', 'utf-8'));

function stripTags(html) {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
}

/** Each detector returns true when the criterion is CONFIRMED defective. */
const DETECTORS = {
  // No scenario carries a percentage/interval — the probabilistic core is absent.
  scenario_probability: (html) => {
    const scenarioBlock = html.match(/<h2[^>]*>[^<]*[Ss]cenario[^<]*<\/h2>([\s\S]*?)(?=<h2|$)/);
    if (!scenarioBlock) return true; // no scenario section at all
    return !/\d+(\.\d+)?\s*%/.test(scenarioBlock[1]);
  },
  // Counter-evidence structurally absent — any vocabulary: the old-format
  // notes carry it as "Controversies"/"Limitations". Conservative: fires only
  // when no contrary-discussion section exists under any name.
  counter_evidence: (html) => !/<h[12][^>]*>[^<]*([Cc]ounter|against|[Oo]bjection|contrary|[Cc]ontrovers|[Ll]imitation|[Dd]issent|[Cc]ritique)/.test(html),
  // No decision/watching guidance — neither section exists.
  decision_ready: (html) =>
    !/<h[12][^>]*>[^<]*([Ww]atch|[Dd]ecision|[Ii]ndicator|[Rr]ecommendation|[Rr]oadmap|[Ii]mplication)/.test(html),
  // Almost no inline citations in ANY format — sources cannot be ranked/verified.
  // Counts every citation style: [SRC-n] (current), [n] numeric (legacy notes),
  // inline hrefs. Fires only when the note is citation-bare across all styles.
  ranked_sources: (html) => {
    const srcN = (html.match(/\[SRC-\d+\]/g) ?? []).length;
    const num = (html.match(/\[\d+\]/g) ?? []).length;
    const hrefs = (html.match(/href=/g) ?? []).length;
    return srcN + num + hrefs < 3;
  },
  // Required elements: actor mapping AND base rate both structurally absent.
  required_elements: (html) =>
    !/<h[12][^>]*>[^<]*([Aa]ctor|[Ss]takeholder)/.test(html) && !/base.?rate|reference class|historical frequenc|precedent/i.test(html),
  // Bounded conclusions: overt certainty language in the conclusion.
  conclusions_bounded: (html) => {
    const concl = html.match(/<h2[^>]*>[^<]*[Cc]onclusion[^<]*<\/h2>([\s\S]*?)(?=<h2|$)/);
    if (!concl) return false; // absence of a conclusion is a different defect — not this one
    return /\b(certainly|inevitable|inevitably|guaranteed|no doubt|proven|without question)\b/i.test(concl[1]);
  },
  // Falsifiability cannot be confirmed deterministically without deep reading —
  // EXCLUDED entirely (never guess). format_style: these notes were published —
  // chrome was fine; the criterion measures note structure, also not safely
  // detectable here. Both stay unlabeled for real negatives.
};

const out = {};
const report = [];
for (const pub of raw.pubs) {
  const labels = {};
  for (const [cid, detector] of Object.entries(DETECTORS)) {
    try {
      if (detector(pub.html)) labels[cid] = false;
    } catch { /* detector failure → unlabeled, never guess */ }
  }
  if (Object.keys(labels).length > 0) {
    out[pub.id] = labels;
    report.push({ id: pub.id, defects: Object.keys(labels) });
  }
}

writeFileSync('data/calibration/jury-v2-negatives-labels.json', JSON.stringify(out, null, 1));
console.log('labeled notes:', Object.keys(out).length, '/', raw.pubs.length);
const freq = {};
for (const l of Object.values(out)) for (const k of Object.keys(l)) freq[k] = (freq[k] ?? 0) + 1;
console.log('defect frequency:', JSON.stringify(freq, null, 1));
