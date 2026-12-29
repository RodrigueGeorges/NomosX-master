try { (process as any).loadEnvFile('.env.local'); } catch { }
const { minicheckCheck } = await import('../lib/quant/minicheck-client');
const t0=Date.now();
const r = await minicheckCheck([{claim:"The sky is blue.",document:"The sky appears blue on a clear day."}]);
console.log('ms',Date.now()-t0, JSON.stringify(r?.results));
process.exit(0);
