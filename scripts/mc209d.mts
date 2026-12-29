try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const doc = "Policy Note 168, Washington Institute for Near East Policy - poll fielded October 4-26, 2026, Israel attitudes, Saudi trend In Saudi Arabia, the drop has been particularly severe; in fall 2022, the proportion who viewed business contacts with Israelis as acceptable had climbed slowly to 44%, effectively equivalent to attitudes in Bahrain. Now, only 1% express this view.";
const claims = [
 "In Saudi Arabia, 44% viewed business contacts with Israelis as acceptable in fall 2022; now only 1% of Saudi respondents do.",
 "Saudi acceptance of business contacts with Israelis fell from 44% in fall 2022 to 1% in the latest poll.",
 "The share of Saudis viewing business contacts with Israelis as acceptable reached 44% in fall 2022 and now stands at only 1%.",
 "In fall 2022 some 44% of Saudis viewed business contacts with Israelis as acceptable; the current figure is 1%.",
];
const r = await minicheckCheck(claims.map(claim => ({ claim, document: doc })));
claims.forEach((c, i) => console.log(i, r?.results?.[i]?.label, '|', c.slice(0, 85)));
process.exit(0);
