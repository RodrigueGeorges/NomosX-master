/** v17 mandatory facts — targeted excerpts as MiniCheck documents */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const mcMod = await import('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;

const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const wi = readFileSync('scripts/v17-sources/policynote168.utf8.txt', 'utf8');
const win = (t: string, needle: string, before = 400, after = 800) => {
  const i = t.indexOf(needle);
  return i < 0 ? '' : t.slice(Math.max(0, i - before), i + after);
};
const wiMethod = win(wi, 'fielded between October 4') + ' ||| ' + win(wi, 'Margin of Error by Country', 100, 900) + ' ||| ' + win(wi, 'All surveys were conducted with 1,000', 0, 400);
const wiIran = win(wi, 'becoming the majority in', 500, 500);
const wiBiz = win(wi, '28% of Saudis agreed', 500, 500);
const wiTimeline = win(wi, 'Key Developments Affecting the Gulf', 200, 3500);
const manual: any[] = [
  { id: 'F200', srcRef: 'V20', extract: wiMethod, context: 'Washington Institute Policy Note 168, methodology appendix and introduction, fall 2026', fait: 'The Washington Institute poll underlying Policy Note 168 was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys of 1,000 respondents per country across Bahrain, Kuwait, Qatar, Saudi Arabia and the United Arab Emirates, with a margin of error of approximately plus or minus 3.12 to 3.15 percentage points at the 95 percent confidence level.' },
  { id: 'F201', srcRef: 'V20', extract: wiIran, context: 'Washington Institute Policy Note 168, section on views of Iran, fall 2026 poll', fait: 'In the fall 2026 Gulf poll, the share of respondents identifying Iran as an enemy became the majority in every surveyed country except Bahrain, ranging from 67 to 83 percent.' },
  { id: 'F202', srcRef: 'V20', extract: wiBiz, context: 'Washington Institute Policy Note 168, figure 6 discussion on business ties with Israelis, fall 2026 poll', fait: 'In the fall 2026 poll, 28 percent of Saudi respondents agreed that allowing Saudi business to have business relations with Israeli companies would be a neutral development, far higher than the 3 percent who characterized it as a positive one.' },
  { id: 'F203', srcRef: 'V20', extract: wiTimeline, context: 'Washington Institute Policy Note 168, Figure 1 key developments timeline February-October 2026', fait: 'On June 17, 2026, the United States and Iran signed a 14-point memorandum of understanding to end hostilities, brokered by Pakistan and Qatar.' },
  { id: 'F204', srcRef: 'V20', extract: wiTimeline, context: 'Washington Institute Policy Note 168, Figure 1 key developments timeline February-October 2026', fait: 'In July 2026, the U.S.-Iran memorandum of understanding collapsed after Iran attacked ships in the Strait of Hormuz.' },
  { id: 'F205', srcRef: 'V20', extract: wiTimeline, context: 'Washington Institute Policy Note 168, Figure 1 key developments timeline February-October 2026', fait: 'During the February-July 2026 U.S.-Israeli military campaign against Iran, strikes targeted Iranian military and government sites as well as Supreme Leader Ali Khamenei and other senior leaders.' },
];
for (const f of manual) {
  const doc = `${f.context} ${f.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: f.fait, document: doc }]);
  const label = r?.results?.[0]?.label ?? 'unjudged';
  console.log(`${f.id} [${f.srcRef}] -> ${label} :: ${(r?.results?.[0]?.rationale ?? '').slice(0, 120)}`);
  if (label === 'supported') {
    f.faitVerifie = f.fait;
    base.push(f);
  }
}
writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1));
console.log(`base now ${base.length} facts`);
process.exit(0);
