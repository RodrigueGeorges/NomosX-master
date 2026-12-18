// Double-blind labeling of integrity-v1 citations: GLM-5.3-Flash (z.ai direct)
// and Nemotron-3-Ultra (OpenRouter free) independently classify each citation:
// PERTINENTE (passage supports the citing sentence) / HORS_SUJET (passage
// off-topic) / NON_SOUTENUE (on-topic but does not support the claim).
// Incremental output — a crash loses nothing.
const fs = require('fs');

const env = {};
for (const line of fs.readFileSync('.env.local', 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_0-9]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '').replace(/\r$/, '');
}

const PROMPT = (citing, passage) => `You are auditing citation integrity in a research note.

CITING SENTENCE (the claim made in the note, which cites this source):
"${citing}"

SOURCE PASSAGE (the passage from the cited source):
"${passage}"

Classify the citation into exactly one category:
- PERTINENTE: the passage is on-topic AND supports the claim made in the citing sentence
- HORS_SUJET: the passage is off-topic — it does not concern the subject of the citing sentence at all
- NON_SOUTENUE: the passage is on-topic but does NOT support the specific claim (claim unsupported, exaggerated, or contradicted)

Answer with exactly one word: PERTINENTE, HORS_SUJET, or NON_SOUTENUE`;

async function labelGLM(citing, passage) {
  const r = await fetch('https://api.z.ai/api/paas/v4/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.GLM_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'glm-5.3-flash',
      messages: [{ role: 'user', content: PROMPT(citing, passage) }],
      max_tokens: 1500, temperature: 0.1,
      // one-word verdicts must not burn 20s of thinking per call — measured
      // 3/min throughput with thinking vs ~20/min without on trivial prompts
      reasoning_effort: 'low',
    }),
  });
  if (!r.ok) throw new Error('glm ' + r.status);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? '';
}

// nemotron via OpenRouter was saturated upstream (429s, 2/584 labels in hours)
// — per the pre-authorized fallback the second labeler is MiniMax M3.1 Flash
// via NVIDIA NIM (different model family from GLM — independence preserved)
async function labelMiniMax(citing, passage) {
  const r = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + env.NVIDIA_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'minimaxai/minimax-m3.1-flash',
      messages: [{ role: 'user', content: PROMPT(citing, passage) }],
      max_tokens: 1500, temperature: 0.1,
      // measured: 12.9s/call with thinking vs 4.7s without on one-word verdicts
      chat_template_kwargs: { enable_thinking: false },
    }),
  });
  if (!r.ok) throw new Error('minimax ' + r.status);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? '';
}

function parseVerdict(text) {
  const t = (text ?? '').toUpperCase();
  if (/HORS.?SUJET/.test(t)) return 'HORS_SUJET';
  if (/NON.?SOUTENUE/.test(t)) return 'NON_SOUTENUE';
  if (/PERTINENTE/.test(t)) return 'PERTINENTE';
  return null;
}

async function worker(rows, labelFn, key, outPath, concurrency, spacingMs) {
  const done = new Set();
  if (fs.existsSync(outPath)) {
    for (const line of fs.readFileSync(outPath, 'utf8').split('\n')) {
      try { done.add(JSON.parse(line).key); } catch {}
    }
  }
  const out = fs.createWriteStream(outPath, { flags: 'a' });
  let idx = 0, written = done.size, errors = 0;
  console.log(`${key}: ${done.size} already done, ${rows.length - done.size} to go`);
  async function one(row) {
    const k = row.pubId + '#' + row.ref + '#' + row.citingSentence.slice(0, 40);
    // claim the key IMMEDIATELY — without this, duplicate keys within one run
    // (same ref cited twice in a note) all get labeled, doubling the spend
    if (done.has(k)) return;
    done.add(k);
    let attempts = 0, ok = false;
    while (attempts < 5 && !ok) {
      attempts++;
      try {
        const raw = await labelFn(row.citingSentence, row.passage);
        const verdict = parseVerdict(raw);
        if (!verdict) throw new Error('unparseable: ' + raw.slice(0, 60));
        out.write(JSON.stringify({ key: k, pubId: row.pubId, ref: row.ref, verdict, raw: raw.slice(0, 120) }) + '\n');
        written++;
        ok = true;
      } catch (e) {
        if (attempts >= 5) {
          errors++;
          // infra failures are NOT written — the key stays pending so a
          // resume retries them (a recorded null would mark it done forever)
          console.log(key + ' permanent-fail: ' + e.message.slice(0, 70));
        } else {
          await new Promise(r => setTimeout(r, attempts * 5000));
        }
      }
    }
    await new Promise(r => setTimeout(r, spacingMs));
  }
  const pending = rows.filter(r => !done.has(r.pubId + '#' + r.ref + '#' + r.citingSentence.slice(0, 40)));
  while (idx < pending.length) {
    const batch = pending.slice(idx, idx + concurrency);
    idx += concurrency;
    await Promise.all(batch.map(one));
    if (written % 100 < concurrency) console.log(`${key}: ${written}/${rows.length} (${errors} err)`);
  }
  out.end();
  console.log(`${key}: DONE — ${written}/${rows.length}, ${errors} errors`);
}

(async () => {
  const rows = fs.readFileSync('data/calibration/integrity-v1-sample600.jsonl', 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l));
  console.log('citations to label:', rows.length);
  // run both labelers in parallel — different providers, no contention
  await Promise.all([
    worker(rows, labelGLM, 'glm', 'data/calibration/integrity-v1-labels-glm.jsonl', 4, 300),
    worker(rows, labelMiniMax, 'minimax', 'data/calibration/integrity-v1-labels-minimax.jsonl', 4, 400),
  ]);
})().catch(e => { console.error('ERR:', e.message); process.exit(1); });
