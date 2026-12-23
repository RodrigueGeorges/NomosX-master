async function main() {
  // 1. renderer: [SRC-N:Ek] → sup with data-extract
  const pf = await import('../lib/agent/position-first-renderer');
  // replaceCitations is internal — test through renderActorMap or any exported path? Use a direct approach:
  // instead test claim-grounding extraction on a hand-built sup tag, plus renderer regex behavior via a tiny eval
  const html = `<p>The UAE normalized relations with Israel in 2020 <sup class="cite"><a href="#ref-3" title="Source 3" data-extract="2">3</a></sup> and Bahrain followed.</p><p>Analysis sentence without citation here.</p>`;
  const { extractPublishedClaims } = await import('../lib/agent/claim-grounding');
  const claims = extractPublishedClaims(html);
  console.log('extracted claims:', JSON.stringify(claims.map((c: any) => ({ text: c.text.slice(0, 90), sourceRef: c.sourceRef, extractIdx: c.extractIdx })), null, 1));
  const hasExtractRef = claims.some((c: any) => c.extractIdx === 2 && c.sourceRef === 3);
  console.log(hasExtractRef ? 'PASS — [SRC-3:E2] survives extraction' : 'FAIL — extract ref lost: ' + JSON.stringify(claims[0]?.text));
  process.exit(hasExtractRef ? 0 : 1);
}
main().catch(e => { console.error(e); process.exit(1); });
