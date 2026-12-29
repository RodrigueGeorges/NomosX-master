/** v17 mandatory facts round 4 — simpler phrasings */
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
const methodWin = win(wi, 'fielded between October 4', 350, 400);
const marginWin = win(wi, 'Margin of Error by Country', 150, 500);
const nWin = win(wi, 'All surveys were conducted with 1,000 respondents', 0, 300);
const bizWin = win(wi, '28% of Saudis agreed', 300, 500);
const manual: any[] = [
  { id: 'F200', srcRef: 'V20', extract: methodWin, context: 'Washington Institute Policy Note 168 introduction', fait: 'The Washington Institute poll underlying Policy Note 168 was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys.' },
  { id: 'F207', srcRef: 'V20', extract: marginWin + ' ... ' + nWin, context: 'Washington Institute Policy Note 168 methodology appendix A', fait: 'The poll surveyed 1,000 respondents per country with a margin of error of approximately plus or minus 3.12 to 3.15 percentage points at the 95 percent confidence level.' },
  { id: 'F202', srcRef: 'V20', extract: bizWin, context: 'Washington Institute Policy Note 168 discussion of business ties with Israelis', fait: 'In Saudi Arabia, 28 percent of respondents agreed that allowing Saudi business to have business relations with Israeli companies would be a neutral development, far higher than the 3 percent who characterized it as a positive one.' },
];
for (const f of manual) {
  const doc = `${f.context} ${f.extract}`.slice(0, 1400);
  const r = await minicheckCheck([{ claim: f.fait, document: doc }]);
  const res = r?.results?.[0] ?? {};
  console.log(`${f.id} -> ${res.label ?? 'unjudged'} :: ${res.raw ?? ''}`);
  if (res.label === 'supported') { f.faitVerifie = f.fait; base.push(f); }
}
writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1));
console.log(`base now ${base.length} facts`);
process.exit(0);
