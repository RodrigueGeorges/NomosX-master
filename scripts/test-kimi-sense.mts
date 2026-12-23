try { (process as any).loadEnvFile('.env.local'); } catch { }
async function imp(path: string): Promise<any> { const m: any = await import(path); return m.default ?? m; }
const scMod = await imp('../lib/agent/sense-control');
const tests = [
  { name: 'legit-tense', fact: 'In May 2026, Trump is linking an Iran peace deal to the Abraham Accords', sent: 'In May 2026, Trump linked a peace deal with Iran to the Abraham Accords.', expect: true },
  { name: 'M2-strength', fact: 'Iran and Turkey did not welcome the normalization.', sent: 'Iran and Turkey rejected the normalization.', expect: false },
  { name: 'M7-consensus', fact: 'One expert deemed expansion improbable.', sent: 'The expert consensus deemed expansion improbable.', expect: false },
];
for (const t of tests) {
  const sc = await scMod.llmSenseControl(t.sent, t.fact);
  console.log(t.name, sc.pass ? 'PASS' : 'FAIL', '(expected', t.expect ? 'PASS' : 'FAIL', ')', '|', (sc.reason ?? '').slice(0, 80), '| err:', !!sc.errored, '| $' + (sc.costUsd ?? 0).toFixed(4));
}
process.exit(0);
