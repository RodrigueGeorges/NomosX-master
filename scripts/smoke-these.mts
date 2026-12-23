const { filterFactuality } = await import('../lib/agent/factuality-filter');
const tests = [
  "The Arab League's position has been one of strict and unwavering non-recognition of Israel since 1948.",
  "The Abraham Accords reshape the regional order by decoupling normalization from the Palestinian track.",
  "The UAE normalized relations with Israel in 2020.",
  "The Arab consensus dissolved under pressure.",
];
const decisions = await filterFactuality(tests, { label: '[smoke]' });
decisions.forEach((d, i) => console.log((d.pass ? 'PASS' : 'REJ') + ' [' + (d.llmClass ?? d.reason) + '] ' + tests[i].slice(0, 80)));
