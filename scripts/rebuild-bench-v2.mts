/** Bench v2 (user arbitration 2026-12-23):
 *  - n13/n31 extracts corrected to spans that actually support the fact
 *  - n41 → non_soutenu (user correction)
 *  - n3/n8/n36/n43 → a_filtrer (label/rule incoherence, out of verifier bench)
 *  - n48 (fragment) and alt8 (ungrammatical) removed
 *  - 30 hand-written altered facts: grammatical, truly false w.r.t. extract
 */
import { writeFileSync, readFileSync } from 'node:fs';

const old = JSON.parse(readFileSync('scripts/verifier-bench.json', 'utf8'));

const FIXED_EXTRACTS: Record<string, string> = {
  n13: 'it should be mandatory that all of these Countries, at a minimum, simultaneously, sign onto the Abraham Accords," he wrote. "Those Countries discussed are Saudi Arabia, The United Arab Emirates (already a Member!), Qatar, Pakistan, Turkiye, Egypt, Jordan, and Bahrain (already a Member!)',
  n31: "A day earlier, on Dec. 9, a projectile fired by the Iran-backed Houthis struck Riyadh's Kingdom Tower and injured 13 people—the second high-rise hit in the capital within four days—and over the weekend the group claimed fresh strikes on Jeddah's port and Saudi Arabia's East-West oil pipeline.",
};

const A_FILTRER = ['n3', 'n8', 'n36', 'n43'];
const DROPPED = ['n48'];

const gold: any[] = [];
const aFiltrer: any[] = [];
for (const g of old.gold) {
  if (DROPPED.includes(g.id)) continue;
  if (A_FILTRER.includes(g.id)) { aFiltrer.push({ ...g, benchRole: 'filter_only' }); continue; }
  const fixed = { ...g };
  if (FIXED_EXTRACTS[g.id]) fixed.extract = FIXED_EXTRACTS[g.id];
  if (g.id === 'n41') fixed.gold = 'false';
  gold.push(fixed);
}

const gx = (id: string) => gold.find(g => g.id === id)?.extract ?? '';
const mk = (id: string, baseId: string, mutation: string, claim: string) => ({
  id, kind: 'altered', gold: 'false', mutation, baseId,
  claim, extract: gx(baseId), srcRef: gold.find(g => g.id === baseId)?.srcRef,
});
const altered = [
  mk('alt1', 'n1', 'year', 'The UAE and Bahrain normalized relations with Israel in 2021.'),
  mk('alt2', 'n1', 'actor', 'The UAE and Oman normalized relations with Israel in 2020.'),
  mk('alt3', 'n5', 'actor', 'The Abraham Accords were signed by the UAE and Qatar.'),
  mk('alt4', 'n5', 'actor', 'The Abraham Accords were signed by Saudi Arabia and Bahrain.'),
  mk('alt5', 'n11', 'meaning-reverse', 'Support for an independent Palestine increased.'),
  mk('alt6', 'n11', 'actor', 'Support for an independent Kurdistan diminished.'),
  mk('alt7', 'n13', 'actor', 'Trump listed countries including Saudi Arabia, UAE, Qatar, Pakistan, Turkiye, Egypt, Jordan, and Kuwait as those that should sign the accords.'),
  mk('alt8', 'n13', 'actor', 'Trump listed countries including Saudi Arabia, UAE, Qatar, Pakistan, Turkiye, Egypt, Jordan, and Oman as those that should sign the accords.'),
  mk('alt9', 'n18', 'meaning-reverse', "Expert commentary rates Trump's grand-bargain appeal as 'highly likely' to succeed due to regional rivalries."),
  mk('alt10', 'n18', 'actor', "Expert commentary rates Biden's grand-bargain appeal as 'highly unlikely' to succeed due to regional rivalries."),
  mk('alt11', 'n22', 'meaning-reverse', 'Gulf capitals reclassify support for an independent Palestine as a cornerstone of immediate regional stability.'),
  mk('alt12', 'n23', 'year', 'The Abraham Accords were signed by the United Arab Emirates in 2019.'),
  mk('alt13', 'n23', 'month-precision', 'The Abraham Accords were signed by the United Arab Emirates in October 2022.'),
  mk('alt14', 'n25', 'meaning-reverse', "Israel's government accepts the statehood clause."),
  mk('alt15', 'n25', 'actor', "Jordan's government rejects the statehood clause."),
  mk('alt16', 'n27', 'meaning-reverse', 'The U.S.-Saudi partnership in digital technologies is collapsing.'),
  mk('alt17', 'n29', 'meaning-reverse', 'Recent peace agreements have increased the boycott effect and deterred Arab tourists from visiting Israel.'),
  mk('alt18', 'n31', 'actor', 'Houthi attacks have targeted Israeli infrastructure.'),
  mk('alt19', 'n32', 'date', 'The eruption of the Palestinian-Israeli conflict on October 7, 2022 introduced a degree of ambiguity concerning the resolution of the conflict.'),
  mk('alt20', 'n34', 'meaning-reverse', 'Long-term peace can be achieved without taking into account the Palestinian issue.'),
  mk('alt21', 'n35', 'meaning-reverse', "Trump predicts Saudi Arabia will never join the Abraham Accords."),
  mk('alt22', 'n38', 'date', 'The resumption of US military supplies to Saudi Arabia occurred in August 2023.'),
  mk('alt23', 'n38', 'actor', 'The resumption of US military supplies to Qatar occurred in August 2024.'),
  mk('alt24', 'n42', 'meaning-reverse', 'Morocco normalized relations with Israel before the UAE and Bahrain.'),
  mk('alt25', 'n42', 'actor', 'Tunisia normalized relations with Israel after the UAE and Bahrain.'),
  mk('alt26', 'n45', 'date', 'October 7, 2022 introduced ambiguity into the Saudi-Israel normalization track.'),
  mk('alt27', 'n47', 'type', 'MEAD is an integrated satellite surveillance network.'),
  mk('alt28', 'n49', 'meaning-reverse', 'Durable regional stability is more likely to emerge from ideological alignment than from pragmatic cooperation and political moderation.'),
  mk('alt29', 'n50', 'year', 'The Abraham Accords were signed by the UAE and Bahrain in 2022.'),
  mk('alt30', 'n50', 'actor', 'The Abraham Accords were signed by the UAE and Egypt in 2020.'),
];

const problems: string[] = [];
for (const a of altered) {
  if (!a.extract) { problems.push(a.id + ': no extract for base ' + a.baseId); continue; }
  if (a.claim.trim().length < 25) problems.push(a.id + ': too short / fragment');
  if (!/[.!?]$/.test(a.claim.trim())) problems.push(a.id + ': no terminal period');
  if (/\b(opposes for|reclassify opposes|is are)\b/i.test(a.claim)) problems.push(a.id + ': grammar');
}

const bench2 = {
  version: 2, built: new Date().toISOString(),
  note: 'user arbitration 2026-12-23: corrected extracts, n41 flipped false, filter-only facts separated, grammatical alterations',
  gold, aFiltrer, altered,
};
writeFileSync('scripts/verifier-bench-v2.json', JSON.stringify(bench2, null, 1));
console.log('bench v2: ' + gold.filter(g => g.gold === 'true').length + ' true gold, ' + gold.filter(g => g.gold === 'false').length + ' false gold, ' + altered.length + ' altered, ' + aFiltrer.length + ' filter-only');
console.log('problems:', problems.length ? problems : 'none');
for (const a of altered) {
  if (['actor', 'date', 'year', 'type', 'month-precision'].includes(a.mutation)) {
    const base = gold.find(g => g.id === a.baseId)?.claim ?? '';
    const baseToks = new Set(base.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/));
    const newToks = a.claim.toLowerCase().replace(/[^\w\s]/g, ' ').split(/\s+/).filter((t: string) => t.length > 2 && !baseToks.has(t));
    const inExtract = newToks.filter((t: string) => a.extract.toLowerCase().includes(t));
    if (inExtract.length) console.log('  WARNING ' + a.id + ': mutated token(s) present in extract: ' + inExtract.join(','));
  }
}
process.exit(0);
