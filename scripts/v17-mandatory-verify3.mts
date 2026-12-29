/** v17 mandatory facts — tight per-fact excerpts */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const mcMod = await import('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;

const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const wi = readFileSync('scripts/v17-sources/policynote168.utf8.txt', 'utf8');
const win = (t: string, needle: string, before = 300, after = 700) => {
  const i = t.indexOf(needle);
  return i < 0 ? '' : t.slice(Math.max(0, i - before), i + after).replace(/\s+/g, ' ');
};
// tight windows, each < ~1200 chars
const methodWin = win(wi, 'fielded between October 4', 350, 450) + ' ... ' + win(wi, 'Margin of Error by Country', 150, 450) + ' ... ' + win(wi, 'All surveys were conducted with 1,000 respondents', 0, 300);
const iranWin = win(wi, 'becoming the majority in', 450, 350);
const bizWin = win(wi, '28% of Saudis agreed', 350, 450);
const tl = win(wi, 'Key Developments Affecting the Gulf', 100, 3000);
const truceWin = tl.includes('memorandum of understanding') ? tl.slice(Math.max(0, tl.indexOf('memorandum of understanding') - 700), tl.indexOf('memorandum of understanding') + 300) : '';
const moupWin = tl.includes('MOU collapses') ? tl.slice(Math.max(0, tl.indexOf('MOU collapses') - 500), tl.indexOf('MOU collapses') + 250) : '';
const khamWin = tl.includes('Khamenei') ? tl.slice(Math.max(0, tl.indexOf('Khamenei') - 600), tl.indexOf('Khamenei') + 400) : '';
console.log('window sizes:', methodWin.length, iranWin.length, bizWin.length, truceWin.length, moupWin.length, khamWin.length);
const manual: any[] = [
  { id: 'F200', srcRef: 'V20', extract: methodWin, context: 'Washington Institute Policy Note 168 methodology and fieldwork note', fait: 'The Washington Institute poll underlying Policy Note 168 was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys of 1,000 respondents per country across Bahrain, Kuwait, Qatar, Saudi Arabia and the United Arab Emirates, with a margin of error of approximately plus or minus 3.12 to 3.15 percentage points at the 95 percent confidence level.' },
  { id: 'F202', srcRef: 'V20', extract: bizWin, context: 'Washington Institute Policy Note 168 discussion of business ties with Israelis', fait: 'In the fall 2026 poll, 28 percent of Saudi respondents agreed that allowing Saudi business to have business relations with Israeli companies would be a neutral development, far higher than the 3 percent who characterized it as a positive one.' },
  { id: 'F203', srcRef: 'V20', extract: truceWin, context: 'Washington Institute Policy Note 168 key developments timeline, June 2026', fait: 'On June 17, 2026, the United States and Iran signed a 14-point memorandum of understanding to end hostilities, brokered by Pakistan and Qatar.' },
  { id: 'F204', srcRef: 'V20', extract: moupWin, context: 'Washington Institute Policy Note 168 key developments timeline, July 2026', fait: 'In July 2026, the U.S.-Iran memorandum of understanding collapsed after Iran attacked ships in the Strait of Hormuz.' },
  { id: 'F205', srcRef: 'V20', extract: khamWin, context: 'Washington Institute Policy Note 168 key developments timeline, February-July 2026', fait: 'During the February-July 2026 U.S.-Israeli military campaign against Iran, strikes targeted Iranian military and government sites as well as Supreme Leader Ali Khamenei and other senior leaders.' },
];
for (const f of manual) {
  const doc = `${f.context} ${f.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: f.fait, document: doc }]);
  const res = r?.results?.[0] ?? {};
  console.log(`${f.id} -> ${res.label ?? 'unjudged'} :: ${JSON.stringify(res).slice(0, 200)}`);
  if (res.label === 'supported') { f.faitVerifie = f.fait; base.push(f); }
}
writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1));
console.log(`base now ${base.length} facts`);
process.exit(0);
