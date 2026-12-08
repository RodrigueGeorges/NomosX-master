/**
 * Exclusion audit (2026-12-08): re-probe every row tagged excluded:content-screening.
 * A genuine poison row reproduces HTTP 422/content-screening TWICE IN A ROW as a
 * singleton. Anything else (success, 429/5xx/network) means the exclusion was a
 * victim of the transient-error bug — the row is reset to the backlog (embeddingModel=NULL).
 * Writes progress + final counts to logs/exclusion-audit.log.
 */
import { prisma } from '../../lib/db';
import * as fs from 'fs';

const log = (m: string) => { console.log(m); fs.appendFileSync('logs/exclusion-audit.log', `${new Date().toISOString()} ${m}\n`); };

async function nimProbe(text: string, key: string): Promise<'ok' | 'poison' | 'transient'> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch('https://integrate.api.nvidia.com/v1/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'nvidia/nemotron-3.5-embed-1b', input: [text], input_type: 'passage', encoding_format: 'float' }),
        signal: AbortSignal.timeout(60000),
      });
      if (res.ok) return 'ok';
      const body = (await res.text()).slice(0, 300);
      if (res.status === 422 || /content.?safe|content.?screen/i.test(body)) {
        if (attempt === 1) return 'poison'; // reproduced twice in a row
        continue;
      }
      return 'transient'; // 429/5xx — not a property of the text
    } catch { return 'transient'; }
  }
  return 'poison';
}

async function main() {
  const key = process.env.NVIDIA_API_KEY;
  if (!key) { console.error('no NVIDIA_API_KEY'); process.exit(1); }
  const rows = await prisma.$queryRawUnsafe<any[]>(
    `SELECT id, title, abstract FROM "Source" WHERE "embeddingModel" = 'excluded:content-screening' ORDER BY id`
  );
  log(`audit start — ${rows.length} excluded rows to re-probe`);
  let poison = 0, rescued = 0, transient = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const text = `${r.title}\n\n${r.abstract}`.trim().slice(0, 2000) || ' ';
    const verdict = await nimProbe(text, key);
    if (verdict === 'poison') poison++;
    else {
      if (verdict === 'transient') transient++;
      await prisma.$executeRawUnsafe(`UPDATE "Source" SET "embeddingModel" = NULL WHERE id = '${String(r.id).replace(/'/g, "''")}'`);
      rescued++;
    }
    if ((i + 1) % 50 === 0) log(`progress ${i + 1}/${rows.length} — poison ${poison}, rescued ${rescued} (of which transient-probe ${transient})`);
    await new Promise(res => setTimeout(res, 350)); // gentle with NIM — shards are running
  }
  log(`audit DONE — total ${rows.length}, genuine poison (422 reproduced twice) ${poison}, rescued to backlog ${rescued} (transient-probe ${transient})`);
  process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
