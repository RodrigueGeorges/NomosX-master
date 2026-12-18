const { probeVerifierCapabilities } = await import('../lib/agent/capability-matrix');
const v = await probeVerifierCapabilities();
console.log('PROBE RESULT:', JSON.stringify({ ok: v.ok, reason: v.reason, probes: v.probes.map(p => `${p.verifier}=${p.enabled ? (p.ok ? 'ok' : 'FAIL') : 'off'}${p.ok ? '' : ' — ' + (p.detail ?? '')}`) }, null, 1));
