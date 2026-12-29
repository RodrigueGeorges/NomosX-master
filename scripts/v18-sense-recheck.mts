import { readFileSync, writeFileSync } from 'fs';
try { (process as any).loadEnvFile('.env.local'); } catch { }
const llmMod: any = await import('../lib/llm/unified-llm');
const callLLM = (llmMod.default ?? llmMod).callLLM;
const base: any[] = JSON.parse(readFileSync('scripts/v18-base.json', 'utf8'));
const ids=['F216','F137','F221','F222','F223','F229','F230','F231'];
const factList=ids.map(id=>{const f=base.find(x=>x.id===id);return `[${id}] ${f.fait} (source: ${f.context})`}).join('\n');
const ANALYSES=[
 "An Israeli assessment published in February helps explain why.",
 "We found no Arab state that has joined since January 2021.",
];
const pairs=ANALYSES.map((s,i)=>`### B${i+1}\nANALYSIS: ${s}`).join('\n\n');
const resp=await callLLM({
 task:'fact_check',provider:'kimi',temperature:0,maxTokens:800,maxCostUsd:0.03,disableThinking:true,
 messages:[
  {role:'system',content:`You audit two UNNUMBERED analysis sentences against verified facts (context included). Flag ONLY if the sentence asserts a factual claim absent from ALL facts or contradicts them. Note: Kazakhstan is a former Soviet republic, NOT an Arab state — its 2025 accession does not bear on claims about Arab states. Publication dates and institutional origins in fact contexts are legitimate support. Answer "B1: OK" or "B1: FLAG — <reason>" per sentence.`},
  {role:'user',content:`VERIFIED FACTS:\n${factList}\n\n${pairs}`},
 ]});
console.log(String(resp.content??''));
console.log('cost',resp.costUsd??0);
process.exit(0);
