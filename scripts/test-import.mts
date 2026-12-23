import * as fv from '../lib/agent/fact-verifier';
const d:any = (fv as any).default ?? fv;
console.log('default keys:', Object.keys(d).slice(0,20).join(','));
