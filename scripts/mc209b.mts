try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const extract = "In Saudi Arabia, the drop has been particularly severe; in fall 2022, the proportion who viewed business contacts with Israelis as acceptable had climbed slowly to 44%, effectively equivalent to attitudes in Bahrain. Now, only 1% express this view.";
const claims = [
 "In Saudi Arabia, in fall 2022 the proportion who viewed business contacts with Israelis as acceptable had climbed slowly to 44%; now only 1% express this view.",
 "The share of Saudis who viewed business contacts with Israelis as acceptable reached 44% in fall 2022.",
 "Only 1% of Saudi respondents now view business contacts with Israelis as acceptable.",
];
const docs = [extract, extract, extract];
const r = await minicheckCheck(claims.map((claim, i) => ({ claim, document: docs[i] })));
claims.forEach((c, i) => console.log(i, r?.results?.[i]?.label, '|', c.slice(0, 80)));
process.exit(0);
