import { readFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const fv = await import('../lib/agent/fact-verifier');
const mcMod = await import('../lib/quant/minicheck-client');
const llmMod = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const base: any[] = JSON.parse(readFileSync('scripts/v17-base.json', 'utf8'));
function overlapDirective(sentence: string, extractRaw: string): number {
  const extract = extractRaw.replace(/"[^"]*"|“[^”]*”/g, ' ');
  const rawS = sentence.replace(/[.,;:!?"“”()]/g, '').split(/\s+/);
  const properSet = new Set(rawS.filter((w, i) => i > 0 && /^[A-Z]/.test(w)).map(w => w.toLowerCase()));
  const sw = fv.normalizeText(sentence).split(' ').map((w: string) => properSet.has(w) ? '#' : w);
  const ej = fv.normalizeText(extract).split(' ').map((w: string) => properSet.has(w) ? '#' : w).join(' ');
  let best = 0;
  for (let n = Math.min(sw.length, 14); n > best; n--) {
    for (let i = 0; i + n <= sw.length; i++) {
      const gram = sw.slice(i, i + n).join(' ');
      if (gram.includes('#')) continue;
      if (gram.length > 4 && ej.includes(gram)) { best = n; break; }
    }
    if (best >= n) break;
  }
  return best;
}
const fact = base.find(f => f.id === 'F11');
const texte = 'In December 2026, Crown Prince Mohammed bin Salman skipped the G20 summit as Houthi attacks intensified.';
const ov = overlapDirective(texte, (fact.extract ?? '') + ' ' + (fact.faitVerifie ?? fact.fait));
const ec = fv.deterministicEntityCheck(texte, fact.extract, fact.context ?? '');
console.log('overlap', ov, 'entity', JSON.stringify(ec));
const doc = `${fact.context ?? ''} ${fact.extract}`.slice(0, 1400);
const r = await mcMod.minicheckCheck([{ claim: texte, document: doc }]);
console.log('minicheck', r?.results?.[0]?.label);
const resp = await callLLM({ task: 'fact_check', provider: 'kimi', temperature: 0, maxTokens: 400, maxCostUsd: 0.03, disableThinking: true, messages: [{ role: 'system', content: 'Does the published sentence have the same sense, strength and modality as the source fact? Past-tense conversion and date anchors allowed. Answer "YES" or "NO — reason".' }, { role: 'user', content: `SOURCE FACT: ${fact.faitVerifie ?? fact.fait}\nPUBLISHED SENTENCE: ${texte}` }] });
console.log('sense', String(resp.content ?? '').slice(0, 150));
process.exit(0);
