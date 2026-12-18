// integrity-v1 extraction: for each citation in the 21 retracted notes,
// resolve the citing sentence, the bibliography entry, the source record,
// and the best supporting passage. Incremental output.
const { PrismaClient } = require('@prisma/client');
const fs = require('fs');
const prisma = new PrismaClient();

const stripTags = (s) => s.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/gi, ' ').replace(/\s+/g, ' ').trim();

function sentenceFromPlainText(text, markerPos) {
  const before = text.slice(0, markerPos);
  const after = text.slice(markerPos);
  const sentStart = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '));
  const endMatch = after.search(/[.!?](\s|$)/);
  const sent = (sentStart >= 0 ? before.slice(sentStart + 2) : before.slice(-400))
             + (endMatch >= 0 ? after.slice(0, endMatch + 1) : after.slice(0, 200));
  return sent.replace(/⟦CIT\d+⟧/g, '').replace(/\s+/g, ' ').trim().slice(0, 600);
}

function tokenize(s) {
  return new Set(s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length > 3));
}

function bestPassage(content, citingSent, maxLen = 700) {
  if (!content) return null;
  const qTok = tokenize(citingSent);
  if (!qTok.size) return null;
  // split into paragraph-ish chunks
  const chunks = content.split(/\n{2,}|(?<=[.!?])\s+(?=[A-Z])/);
  // sliding windows of ~3 sentences, each scored — keep top-3 DISTINCT windows
  // (passage-level metric: unsupported only if none of the top-3 supports)
  const scoredWindows = [];
  for (let i = 0; i < chunks.length; i++) {
    const window = chunks.slice(i, i + 3).join(' ').slice(0, maxLen * 2);
    const wTok = tokenize(window);
    let overlap = 0;
    for (const t of qTok) if (wTok.has(t)) overlap++;
    scoredWindows.push({ text: window, score: overlap / qTok.size, idx: i });
  }
  scoredWindows.sort((a, b) => b.score - a.score);
  const top3 = [];
  for (const w of scoredWindows) {
    if (w.score <= 0) break;
    // skip windows overlapping an already-selected one (same evidence)
    if (top3.some(t => Math.abs(t.idx - w.idx) < 3)) continue;
    top3.push({ text: w.text.slice(0, maxLen), overlapScore: Math.round(w.score * 100) / 100 });
    if (top3.length >= 3) break;
  }
  if (!top3.length) return null;
  return { text: top3[0].text, overlapScore: top3[0].overlapScore, top3 };
}

(async () => {
  const data = JSON.parse(fs.readFileSync('data/calibration/jury-v2-negatives-raw.json', 'utf8'));
  const pubs = data.pubs;
  const out = fs.createWriteStream('data/calibration/integrity-v1-citations.jsonl');
  let stats = { citations: 0, resolved: 0, passageFound: 0, noBiblioRef: 0, noSourceMatch: 0, noPassage: 0 };

  for (const pub of pubs) {
    // Pre-clean style/script blocks ONCE on the whole document — window-based
    // stripping cuts through block boundaries and lets CSS leak into sentences.
    const html = (pub.html || '').replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ').replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ');
    // bibliography: <span class="apa-ref" id="ref-N">...<em>Title</em>. venue. <a href="URL"
    const biblio = {};
    const bibRe = /<span class="apa-ref" id="ref-(\d+)">(.*?)<\/span>\s*(?=<span class="apa-ref" id="ref-|<\/|<h|$)/gs;
    // simpler: split on apa-ref spans
    const spans = html.split(/<span class="apa-ref" id="ref-(\d+)">/).slice(1);
    for (let i = 0; i + 1 < spans.length; i += 2) {
      const num = spans[i];
      const body = spans[i + 1].split(/<span class="apa-ref" id="ref-/)[0];
      const emMatch = body.match(/<em>(.*?)<\/em>/);
      const urlMatch = body.match(/href="(https?:\/\/[^"]+)"/);
      biblio[num] = { title: emMatch ? stripTags(emMatch[1]) : null, url: urlMatch ? urlMatch[1] : null };
    }

    // db sources for this pub
    const dbPub = await prisma.thinkTankPublication.findUnique({ where: { id: pub.id }, select: { sourceIds: true } });
    const sourceIds = dbPub?.sourceIds ?? [];
    const sources = sourceIds.length
      ? await prisma.source.findMany({ where: { id: { in: sourceIds } }, select: { id: true, title: true, url: true, abstract: true } })
      : [];
    const byUrl = new Map(sources.filter(s => s.url).map(s => [s.url.replace(/\/$/, '').toLowerCase(), s]));
    const chunkRows = sourceIds.length
      ? await prisma.sourceChunk.findMany({ where: { sourceId: { in: sourceIds } }, select: { sourceId: true, content: true }, orderBy: { chunkIndex: 'asc' } })
      : [];
    const chunksBySource = new Map();
    for (const c of chunkRows) {
      if (!chunksBySource.has(c.sourceId)) chunksBySource.set(c.sourceId, []);
      chunksBySource.get(c.sourceId).push(c.content);
    }

    // citation anchors — replace each with a unique plain-text marker BEFORE
    // stripping, so sentence extraction happens on clean text with zero risk
    // of tag-boundary artifacts (CSS, base64 images leaking through windows).
    const anchorRe = /<a href="#ref-(\d+)"[^>]*data-evidence="E\d+"[^>]*>/g;
    let m;
    const citations = [];
    let marked = '';
    let lastIdx = 0, citSeq = 0;
    while ((m = anchorRe.exec(html)) !== null) {
      marked += html.slice(lastIdx, m.index) + ` ⟦CIT${citSeq}⟧ `;
      citations.push({ ref: m[1], marker: `⟦CIT${citSeq}⟧` });
      citSeq++;
      lastIdx = m.index + m[0].length;
    }
    marked += html.slice(lastIdx);
    const plainText = stripTags(marked);
    // dedupe same ref cited multiple times — keep first occurrence per ref for labeling economy? NO: each citation instance is a separate claim — keep all but cap per note
    for (const cit of citations.slice(0, 120)) {
      stats.citations++;
      const mpos = plainText.indexOf(cit.marker);
      const citing = mpos >= 0 ? sentenceFromPlainText(plainText, mpos) : '';
      if (citing.length < 30) { stats.noPassage++; continue; }
      const bib = biblio[cit.ref];
      if (!bib || (!bib.url && !bib.title)) { stats.noBiblioRef++; continue; }
      // resolve source by url
      let src = null;
      if (bib.url) src = byUrl.get(bib.url.replace(/\/$/, '').toLowerCase()) ?? null;
      if (!src && bib.title) {
        const normT = bib.title.toLowerCase().slice(0, 60);
        src = sources.find(s => (s.title ?? '').toLowerCase().slice(0, 60) === normT) ?? null;
      }
      if (!src) { stats.noSourceMatch++; continue; }
      stats.resolved++;
      const chunks = chunksBySource.get(src.id) ?? [];
      let passage = null;
      if (chunks.length) {
        // score each chunk, keep top 3 (passage-level metric: a claim is
        // unsupported only if NONE of the top-3 supports it)
        const qTok = tokenize(citing);
        const scoredChunks = [];
        for (const c of chunks) {
          const wTok = tokenize(c);
          let overlap = 0;
          for (const t of qTok) if (wTok.has(t)) overlap++;
          const score = qTok.size ? overlap / qTok.size : 0;
          scoredChunks.push({ text: c.slice(0, 700), overlapScore: Math.round(score * 100) / 100 });
        }
        scoredChunks.sort((a, b) => b.overlapScore - a.overlapScore);
        const top3 = scoredChunks.slice(0, 3).filter(p => p.overlapScore > 0);
        if (top3.length) passage = { text: top3[0].text, overlapScore: top3[0].overlapScore, top3 };
      }
      if (!passage) passage = bestPassage(src.abstract || '', citing);
      if (!passage) { stats.noPassage++; continue; }
      stats.passageFound++;
      out.write(JSON.stringify({
        pubId: pub.id, pubTitle: (pub.title ?? '').slice(0, 120),
        ref: cit.ref, citingSentence: citing,
        sourceId: src.id, sourceTitle: (src.title ?? '').slice(0, 120), sourceUrl: bib.url,
        passage: passage.text, passageOverlap: passage.overlapScore, top3Passages: passage.top3 ?? undefined,
      }) + '\n');
    }
    console.log(`${pub.id}: ${citations.length} citations, biblio entries: ${Object.keys(biblio).length}, sources in db: ${sources.length}`);
  }
  out.end();
  console.log('STATS:', JSON.stringify(stats));
  await prisma.$disconnect();
})().catch(e => { console.error('ERR:', e.message.slice(0, 300)); process.exit(1); });
