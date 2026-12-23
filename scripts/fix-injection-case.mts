import { readFileSync, writeFileSync } from 'fs';
const STOP = new Set(['The', 'A', 'An', 'In', 'On', 'At', 'As', 'By', 'For', 'With', 'This', 'That', 'These', 'It', 'He', 'She', 'They', 'But', 'And', 'Or', 'If', 'When', 'While', 'After', 'Before', 'During']);
function fixCasing(fait: string): string {
  const m = fait.match(/^(In (?:\w+ )?\d{4}, )(.)/);
  if (!m) return fait;
  const rest = fait.slice(m[1].length);
  const firstWord = rest.split(/\s/)[0];
  // lowercase only common words — proper nouns keep their capital
  if (!STOP.has(firstWord) && /^[A-Z]/.test(firstWord)) {
    // proper noun was incorrectly lowercased — restore
    return m[1] + firstWord.charAt(0).toUpperCase() + rest.slice(firstWord.length);
  }
  return fait;
}
const v = JSON.parse(readFileSync('scripts/v14ckpt-b-verified.json', 'utf8'));
let fixed = 0;
for (const f of v) {
  if (!f.dateInjected) continue;
  // rebuild cleanly from the original content
  const orig = f.faitVerifie ?? f.fait;
  const pubMatch = f.fait.match(/^(In (?:\w+ )?\d{4}, )/);
  if (!pubMatch) continue;
  const firstWord = orig.split(/\s/)[0];
  const continuation = STOP.has(firstWord) ? orig.charAt(0).toLowerCase() + orig.slice(1) : orig;
  const rebuilt = pubMatch[1] + continuation;
  if (rebuilt !== f.fait) { f.fait = rebuilt; fixed++; }
}
writeFileSync('scripts/v14ckpt-b-verified.json', JSON.stringify(v, null, 1));
console.log('fixed casing on', fixed, 'injected facts');
// regenerate the audit package with corrected strings
const rej = JSON.parse(readFileSync('scripts/v14ckpt-b-rejections.json', 'utf8'));
const acc = v.map((x: any, i: number) => ({ auditId: 'A' + (i + 1), chainVerdict: 'accepted', fait: x.fait, extrait: x.extract, srcRef: x.srcRef, p_yes: x.p_yes, attributed: !!x.attributed }));
const rejs = rej.map((r: any, i: number) => ({ auditId: 'R' + (i + 1), chainVerdict: 'rejected', rejectStage: r.stage, rejectReason: r.reason, fait: r.fait, extrait: r.extract ?? '', srcRef: r.srcRef, p_yes: r.p_yes ?? null }));
writeFileSync('scripts/audit-v14-faits.json', JSON.stringify({ description: 'v14 chain facts — nouveaux faits pour audit utilisateur', accepted: acc.length, rejected: rejs.length, faits: [...acc, ...rejs] }, null, 1));
console.log('audit regenerated:', acc.length, 'accepted /', rejs.length, 'rejected');
