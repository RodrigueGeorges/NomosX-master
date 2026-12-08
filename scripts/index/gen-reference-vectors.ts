/**
 * Generate reference-vectors.json for the /embed startup self-check.
 * Mixed input types (2026-12-08): query entries validate the runtime path,
 * passage entries validate the document path reused on the weekly GPU batch.
 * Pure NIM API calls — no local model needed. Output: services/embed/reference-vectors.json
 */
import * as fs from 'fs';

const ENTRIES = [
  { text: 'monetary policy inflation eurozone', input_type: 'query' },
  { text: 'politique monétaire inflation zone euro', input_type: 'query' },
  { text: 'artificial intelligence regulation european union', input_type: 'query' },
  { text: 'The European Central Bank and the transmission of monetary policy\n\nThis paper studies how interest rate decisions transmit to lending conditions across eurozone banks, with attention to heterogeneous balance sheet structures and the bank lending channel.', input_type: 'passage' },
  { text: 'La souveraineté stratégique européenne en matière de défense\n\nCette thèse examine les conditions institutionnelles et capacitaires d une autonomie stratégique européenne, à partir des programmes de capacités de défense et des contraintes de financement national.', input_type: 'passage' },
];

async function nimEmbed(texts: string[], inputType: string, key: string): Promise<number[][]> {
  const res = await fetch('https://integrate.api.nvidia.com/v1/embeddings', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'nvidia/nemotron-3.5-embed-1b', input: texts, input_type: inputType, encoding_format: 'float' }),
  });
  if (!res.ok) throw new Error(`NIM HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  return j.data.sort((a: any, b: any) => a.index - b.index).map((d: any) => d.embedding);
}

async function main() {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) throw new Error('no NVIDIA_API_KEY');
  const out: any[] = [];
  for (const type of ['query', 'passage']) {
    const entries = ENTRIES.filter(e => e.input_type === type);
    const vecs = await nimEmbed(entries.map(e => e.text), type, key);
    entries.forEach((e, i) => out.push({ text: e.text, input_type: type, embedding: vecs[i] }));
  }
  fs.mkdirSync('services/embed', { recursive: true });
  fs.writeFileSync('services/embed/reference-vectors.json', JSON.stringify({ entries: out }));
  console.log(`reference-vectors.json written — ${out.length} entries (${out.filter(e => e.input_type === 'query').length} query + ${out.filter(e => e.input_type === 'passage').length} passage)`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
