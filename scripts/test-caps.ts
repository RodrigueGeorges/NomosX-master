async function main() {
  const { enforceCitedFactCap, enforceSourceShareCap } = await import('../lib/agent/cited-fact-cap');
  // sup-tag html: 120 unique facts on source 3 (dominant) + spread others
  let html = '';
  for (let i = 0; i < 120; i++) {
    html += `<p>Fact number ${i} with distinct content padding words here <sup class="cite"><a href="#ref-3" title="Source 3" data-extract="1">3</a></sup>.</p>`;
  }
  for (let i = 0; i < 40; i++) {
    html += `<p>Other fact ${i} with some other distinct padding <sup class="cite"><a href="#ref-5" title="Source 5">5</a></sup>.</p>`;
  }
  const share = enforceSourceShareCap(html, 0.15);
  console.log('share cap: perSource', JSON.stringify(share.perSource), 'stripped', share.stripped);
  const cap = enforceCitedFactCap(html, 100);
  console.log('fact cap: citedFacts', cap.citedFacts, 'stripped', cap.stripped);
  const okShare = share.stripped > 100 && share.perSource[3] === 120;
  const okCap = cap.citedFacts === 160 && cap.stripped > 0;
  console.log((okShare ? 'SHARE PASS' : 'SHARE FAIL') + ' / ' + (okCap ? 'CAP PASS' : 'CAP FAIL'));
  // literal brackets still work
  const lit = enforceCitedFactCap('<p>x [SRC-1].</p>'.repeat(3), 2);
  console.log('literal brackets: citedFacts', lit.citedFacts, 'stripped', lit.stripped);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
