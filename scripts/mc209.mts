try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const doc = "Policy Note 168, Washington Institute for Near East Policy - poll fielded October 4-26, 2026, Israel attitudes, Saudi trend In Saudi Arabia, the drop has been particularly severe; in fall 2022, the proportion who viewed business contacts with Israelis as acceptable had climbed slowly to 44%, effectively equivalent to attitudes in Bahrain. Now, only 1% express this view.";
const claims = [
 "In Saudi Arabia, the proportion who viewed business contacts with Israelis as acceptable climbed to 44% in fall 2022; in the latest poll only 1% express this view.",
 "In Saudi Arabia, the share viewing business contacts with Israelis as acceptable was 44% in fall 2022 and fell to 1% by the October 2026 survey.",
 "In Saudi Arabia, the proportion viewing business contacts with Israelis as acceptable reached 44% in fall 2022 and now stands at 1%.",
 "Saudi respondents who viewed business contacts with Israelis as acceptable numbered 44% in fall 2022 and only 1% in the current poll.",
 "In Saudi Arabia, acceptance of business contacts with Israelis fell from 44% in fall 2022 to 1% in the October 2026 poll.",
];
const r = await minicheckCheck(claims.map(claim => ({ claim, document: doc })));
claims.forEach((c, i) => console.log(i, r?.results?.[i]?.label, '|', c.slice(0, 90)));
process.exit(0);
