/** v17 mandatory facts — manually extracted from primary sources, MiniCheck-verified */
import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const mcMod = await import('../lib/quant/minicheck-client');
const minicheckCheck = mcMod.minicheckCheck;

const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
const srcText: Record<string, string> = {
  V20: readFileSync('scripts/v17-sources/policynote168.utf8.txt', 'utf8'),
  V24: readFileSync('scripts/v17-sources/whitehouse-decl.txt', 'utf8'),
};
const manual: any[] = [
  { id: 'F200', srcRef: 'V20', fait: 'The Washington Institute poll underlying Policy Note 168 was fielded between October 4 and October 26, 2026, in face-to-face nationally representative surveys of 1,000 respondents per country across Bahrain, Kuwait, Qatar, Saudi Arabia and the United Arab Emirates, with a margin of error of approximately plus or minus 3.12 to 3.15 percentage points at the 95 percent confidence level.' },
  { id: 'F201', srcRef: 'V20', fait: 'In the fall 2026 Gulf poll, the share of respondents identifying Iran as an enemy became the majority in every surveyed country except Bahrain, ranging from 67 to 83 percent.' },
  { id: 'F202', srcRef: 'V20', fait: 'In the fall 2026 poll, 28 percent of Saudi respondents agreed that allowing Saudi business to have business relations with Israeli companies would be a neutral development, far higher than the 3 percent who characterized it as a positive one.' },
  { id: 'F203', srcRef: 'V20', fait: 'On June 17, 2026, the United States and Iran signed a 14-point memorandum of understanding to end hostilities, brokered by Pakistan and Qatar.' },
  { id: 'F204', srcRef: 'V20', fait: 'In July 2026, the U.S.-Iran memorandum of understanding collapsed after Iran attacked ships in the Strait of Hormuz.' },
  { id: 'F205', srcRef: 'V20', fait: 'During the February-July 2026 U.S.-Israeli military campaign against Iran, strikes targeted Iranian military and government sites as well as Supreme Leader Ali Khamenei and other senior leaders.' },
  { id: 'F206', srcRef: 'V24', fait: 'On September 15, 2020, the Abraham Accords Declaration was issued, recognizing the importance of maintaining and strengthening peace in the Middle East based on mutual understanding and coexistence, and welcoming progress in establishing diplomatic relations between Israel and its neighbors.' },
];
for (const f of manual) {
  const doc = (srcText[f.srcRef] ?? '').slice(0, 6000);
  const r = await minicheckCheck([{ claim: f.fait, document: doc }]);
  const label = r?.results?.[0]?.label ?? 'unjudged';
  console.log(`${f.id} [${f.srcRef}] -> ${label}`);
  if (label === 'supported') {
    f.extract = doc.slice(0, 1400);
    f.context = `${f.srcRef} primary document`;
    f.faitVerifie = f.fait;
    base.push(f);
  }
}
writeFileSync('scripts/v17-base.json', JSON.stringify(base, null, 1));
console.log(`base now ${base.length} facts`);
process.exit(0);
