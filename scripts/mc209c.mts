try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const doc = "In Saudi Arabia, the drop has been particularly severe; in fall 2022, the proportion who viewed business contacts with Israelis as acceptable had climbed slowly to 44%, effectively equivalent to attitudes in Bahrain. Now, only 1% express this view.";
const claims = [
 "In the current survey, only 1% of Saudis view business contacts with Israelis as acceptable.",
 "Saudi acceptance of business contacts with Israelis now stands at 1%.",
 "Now only 1% of Saudi respondents view business contacts with Israelis as acceptable.",
 "The share of Saudis who view business contacts with Israelis as acceptable is now 1%.",
 "Saudi respondents now expressing the view that business contacts with Israelis are acceptable number only 1%.",
];
const r = await minicheckCheck(claims.map(claim => ({ claim, document: doc })));
claims.forEach((c, i) => console.log(i, r?.results?.[i]?.label, '|', c.slice(0, 85)));
process.exit(0);
