/** Splice validated insertion sentences into v17-note-draft.md.
 *  Every sentence passed overlap/entity/FLOATING/kimi-sense/MiniCheck.
 *  Citations [n] resolved against the rebuilt bibliography. */
import { readFileSync, writeFileSync } from 'fs';

const note = readFileSync('scripts/v17-note-draft.md', 'utf8');
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const ids: string[] = JSON.parse(readFileSync('scripts/v17-selected-ids.json', 'utf8'));
const selected = ids.map(id => base.find(f => f.id === id)).filter(Boolean);
const seen = new Map<string, any>();
for (const f of selected) { const r = String(f.srcRef ?? ''); if (!seen.has(r)) seen.set(r, f); }
const numOf = new Map<string, number>();
let n = 1;
for (const [ref] of seen) numOf.set(ref, n++);
const cite = (id: string) => `[${numOf.get(String(base.find(f => f.id === id)?.srcRef))}]`;

// groups: anchor = exact existing line; items appended after it in order,
// each subsequent item's anchor is the previous item's full new line.
const GROUPS: Array<{ anchor: string; items: Array<{ id: string; text: string }> }> = [
  { anchor: 'Washington pursued that normalization drive in order to knit key allies together against Iran and other regional threats. [1]',
    items: [{ id: 'F36', text: 'Normalization opened Israeli defense and intelligence capabilities to Gulf states and reinforced their national security.' }] },
  { anchor: 'A war pitting Iran against the United States and Israel began in February 2026. [3]',
    items: [
      { id: 'F205', text: 'Ali Khamenei and other senior Iranian leaders were among those targeted by U.S. and Israeli strikes during the February-July 2026 campaign.' },
      { id: 'F203', text: 'In June 2026, the U.S. and Iran signed a 14-point agreement to end hostilities, brokered by Pakistan and Qatar.' },
      { id: 'F16', text: 'In December 2026, Trump claimed Iran was badly weakened, its military and arms-making capacity heavily damaged.' },
    ] },
  { anchor: "That memorandum fell apart in July 2026 after Iran attacked shipping in the Strait of Hormuz. [3]",
    items: [{ id: 'F61', text: 'A projectile fired by the Iran-backed Houthis struck the Kingdom Tower in Riyadh on Dec. 9, injuring 13 people.' }] },
  { anchor: 'On December 1, Saudi Arabia and Qatar signed a defense cooperation agreement. [3]',
    items: [
      { id: 'F200', text: 'The poll underlying Washington Institute Policy Note 168 was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys.' },
      { id: 'F207', text: 'The margin of error by country ranged from ±3.12 to ±3.15 percentage points at the 95% confidence level, on samples of 1,000 respondents.' },
      { id: 'F201', text: 'In that survey, the share of respondents identifying Iran as an enemy reached a majority in every country polled except Bahrain, ranging from 67% to 83%.' },
    ] },
  { anchor: 'The initiative also calls for the establishment of a Palestinian state whose capital would be East Jerusalem. [7]',
    items: [
      { id: 'F56', text: 'The Palestinian people viewed the Arab Peace Initiative as laying down the least conditions needed to negotiate a two-state peace agreement.' },
      { id: 'F45', text: "Iran and Turkey did not welcome the normalization between Israel and Arab states because it overlooked the Palestinians' interests." },
    ] },
  { anchor: "In December 2026, Saudi Arabia conditioned normalization with Israel on a route to Palestinian statehood that Israel's new government still rejected. [6]",
    items: [{ id: 'F5', text: 'In November 2025, Crown Prince Mohammed bin Salman told Trump the kingdom was open to joining the Abraham Accords as long as there was "a clear path" toward a two-state solution.' }] },
  { anchor: 'Saudi Arabia indicated its readiness to host talks between Prime Minister Gadi Eisenkot and Palestinian Authority President Mahmoud Abbas on a two-state pathway in exchange for Arab normalization with Israel. [9]',
    items: [
      { id: 'F170', text: 'The statements followed a meeting between Eizenkot and Trump.' },
      { id: 'F159', text: 'In December 2026, Trump said Saudi Arabia was "very close" to joining the Abraham Accords.' },
      { id: 'F176', text: 'Trump is pressing the kingdom to establish diplomatic relations with Israel before Washington finalizes the multibillion-dollar civilian nuclear cooperation agreement.' },
      { id: 'F177', text: "Trump's commitment to conditioning the agreement on Saudi accession to the Abraham Accords remains in place." },
      { id: 'F178', text: "The agreement's entry into force requires an exchange of diplomatic notes that will not happen until Riyadh meets the normalization condition." },
      { id: 'F138', text: 'For Riyadh, the price of normalization is advancing a two-state framework and a clear pathway to Palestinian statehood.' },
    ] },
  { anchor: 'Saudi Arabia, the UAE, and Qatar have consistently provided billions of dollars for Palestinian refugees, salaries, and essential public services. [1]',
    items: [
      { id: 'F18', text: 'Attempts to settle the question of Palestinian refugees, which started in 1948, have uniformly come to nothing.' },
      { id: 'F112', text: 'Near unanimity now backs a more active Arab peacemaking role in the Palestinian-Israeli conflict: agreement ranges from 80% in Kuwait to 94% in Qatar.' },
    ] },
];

let out = note;
for (const g of GROUPS) {
  if (!out.includes(g.anchor)) { console.log('ANCHOR MISSING:', g.anchor.slice(0, 70)); continue; }
  let block = g.anchor;
  for (const it of g.items) {
    block += `\n\n${it.text} ${cite(it.id)}`;
  }
  out = out.replace(g.anchor, block);
}
// third answer sentence (kimi attribution control: YES; appuis F113,F203,F102,F142)
const marker = "*Analysis [6] [8] [1]:* The Arab Peace Initiative was regarded as establishing the 'minimum requirements' for negotiating a two-state peace agreement.";
const a3 = "*Analysis [3] [4]:* The Iran war, its June truce and the Mecca pact showed the new security architecture being assembled precisely as the region's threat environment deteriorated.";
if (out.includes(marker)) out = out.replace(marker, marker + '\n\n' + a3);
else console.log('answer marker missing');
// delete c/p1 implication (appuis F131 has no validated sentence)
const lines = out.split('\n');
const impIdx = lines.findIndex(l => l.includes("Riyadh's own agenda held normalization"));
if (impIdx >= 0) lines.splice(impIdx, 1);
out = lines.join('\n');
writeFileSync('scripts/v17-note-draft.md', out);
console.log('spliced. words:', out.split(/\s+/).length);
process.exit(0);
