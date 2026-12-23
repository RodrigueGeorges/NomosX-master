const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const t = Date.now();
const r = await minicheckCheck([{ claim: 'The sky is blue.', document: 'The sky is blue on clear days.' }]);
console.log('mc probe:', r ? 'ALIVE ' + Date.now() - t + 'ms' : 'DEAD', r?.results?.[0]?.label ?? '');
