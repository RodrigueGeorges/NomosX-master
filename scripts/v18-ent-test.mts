const fv = await import('../lib/agent/fact-verifier');
const cases: [string,string,string][] = [
 ["On 7 August it concluded a joint defence agreement with Turkey and Pakistan.","Türkiye Pakistan August 7, 2026","SPA Makkah summit"],
 ["On 10 October a Houthi strike on Riyadh's international airport killed thirteen people.","10 Houthis strike Riyadh's King Khalid International Airport, killing thirteen and injuring hundreds.","Policy Note 168 Figure 1 timeline, October 2026"],
 ["Four of the Arab League's 22 members joined between September 2020 and January 2021.","signed on September 15, 2020 ... December 22, 2020 ... January 6, 2021","MEI Abraham Accords backgrounder; Arab League has 22 member states"],
 ["A Saudi official told Israel's Kan news on 23 December that the kingdom was prepared to host Prime Minister Gadi Eisenkot and President Mahmoud Abbas.","a Saudi official told KAN News on Wednesday ... Prime Minister Gadi Eisenkot and Palestinian Authority President Mahmoud Abbas","JPost/KAN 23 Dec 2026; KAN = Israel's Kan News"],
];
for (const [c,e,x] of cases) {
  const r = fv.deterministicEntityCheck(c,e,x);
  console.log(r.pass?'PASS':'FAIL', JSON.stringify(r.missing), '|', c.slice(0,60));
  console.log('   entities:', fv.extractEntities(c).join(' | '));
}
process.exit(0);
