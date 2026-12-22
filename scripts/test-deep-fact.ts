/**
 * Directive test: a fact located AFTER the 20000th character of its source
 * document must be found by passage retrieval and verified supported.
 */
async function main() {
  const { topPassages, sentenceWindows } = await import('../lib/agent/passage-retrieval');

  // build a 30k-char document: filler methodology/intro prose, then the
  // crucial result planted at ~25000 chars
  const fillerPara = 'The literature on regional security architecture examines alliance formation and threat perception across multiple theaters. '.repeat(8);
  const filler: string[] = [];
  while (filler.join(' ').length < 24000) filler.push(fillerPara);
  const plantedSentence = 'Saudi Arabia conditioned normalization with Israel on a clear path to Palestinian statehood in the 2024 negotiations.';
  const tail = 'These findings suggest further research into compensation mechanisms. '.repeat(10);
  const doc = filler.join(' ') + ' ' + plantedSentence + ' ' + tail;
  console.log('document length:', doc.length, '| planted at offset:', doc.indexOf(plantedSentence));

  const claim = 'Saudi Arabia conditioned normalization with Israel on a clear path to Palestinian statehood';
  const passages = await topPassages(doc, claim, { maxPassages: 3, maxChars: 1000 });
  console.log('windows total:', sentenceWindows(doc, 1000).length, '| top passages offsets:', passages.map(p => p.approxOffset).join(', '));
  const hit = passages.find(p => p.text.includes(plantedSentence.slice(0, 60)));
  console.log('planted passage in top-3:', !!hit, hit ? `at offset ${hit.approxOffset} (lexical ${hit.lexical.toFixed(2)}, semantic ${hit.semantic.toFixed(2)})` : '—');

  // full loop: verify with MiniCheck that the fact is SUPPORTED through the passage
  process.env.NOMOSX_MINICHECK = '1';
  const { minicheckCheck } = await import('../lib/quant/minicheck-client');
  if (hit) {
    const mc = await minicheckCheck([{ claim, document: hit.text }]);
    console.log('MiniCheck verdict on retrieved passage:', mc?.results?.[0]?.label, '(must be supported)');
    const pass = mc?.results?.[0]?.label === 'supported';
    console.log(pass ? 'TEST PASS — fact after 20000th char found and verified' : 'TEST FAIL');
    process.exit(pass ? 0 : 1);
  }
  console.log('TEST FAIL — passage not retrieved');
  process.exit(1);
}
main().catch(e => { console.error(e.message?.slice(0, 200)); process.exit(1); });
