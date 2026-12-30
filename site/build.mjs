/**
 * Builds the public site into site/dist. No dependency, no database, no server.
 *   node site/build.mjs
 * To publish a note: add content/notes/<slug>.md and its entry in notes.json.
 * The sha256 must be that of the audited text: any other text stops the build.
 */
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, 'dist');
const URL_BASE = 'https://nomosx.netlify.app';
const REPO = 'https://github.com/RodrigueGeorges/NomosX-master';
const read = p => readFileSync(join(ROOT, p), 'utf8');
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const longDate = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/* ---------- Markdown: only what our notes use, anything else is an error ---------- */
function inline(text, sources) {
  return esc(text)
    .replace(/https?:\/\/[^\s<]+[^\s<.,;)]/g, u => `<a href="${u}">${u}</a>`)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[\s(])\*([^*]+?)\*/g, '$1<em>$2</em>')
    .replace(/\[(\d+)\]/g, (_, n) => {
      if (!sources.has(n)) throw new Error(`reference [${n}] has no source`);
      return `<a class="ref" href="#s${n}" aria-label="Source ${n}">[${n}]</a>`;
    });
}
export function renderNote(md) {
  const [body, bibliography = ''] = md.split(/^## Sources\s*$/m);
  const refs = [...bibliography.matchAll(/^(\d+)\. (.+)$/gm)];
  const sources = new Set(refs.map(r => r[1]));
  const blocks = body.trim().split(/\n{2,}/);
  const title = blocks.shift().replace(/^# /, '');
  const html = blocks.map(b => {
    const lines = b.split('\n');
    if (b.startsWith('## ')) return `<h2>${inline(b.slice(3), sources)}</h2>`;
    if (b.startsWith('### ')) return `<h3>${inline(b.slice(4), sources)}</h3>`;
    if (lines.every(l => l.startsWith('- '))) return `<ul>${lines.map(l => `<li>${inline(l.slice(2), sources)}</li>`).join('\n')}</ul>`;
    if (lines.every(l => /^\d+\. /.test(l))) return `<ol>${lines.map(l => `<li>${inline(l.replace(/^\d+\. /, ''), sources)}</li>`).join('\n')}</ol>`;
    if (lines.every(l => l.startsWith('|'))) {
      const rows = lines.filter((_, i) => i !== 1).map(l => l.slice(1, -1).split('|').map(c => inline(c.trim(), sources)));
      const [head, ...rest] = rows;
      return `<div class="table"><table><thead><tr>${head.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead><tbody>${rest.map(r => `<tr>${r.map((c, i) => `<td data-label="${head[i].replace(/<[^>]+>/g, '')}">${c}</td>`).join('')}</tr>`).join('\n')}</tbody></table></div>`;
    }
    if (/^[#>|`]|^- /m.test(b)) throw new Error(`unsupported block: ${b.slice(0, 60)}`);
    return `<p>${inline(lines.join(' '), sources)}</p>`;
  });
  // The bibliography never links to itself.
  const list = refs.map(([, n, t]) => `<li id="s${n}" value="${n}">${inline(t, sources)}</li>`).join('\n');
  return { title, dek: blocks[0]?.match(/^\*\*(.+)\*\*$/)?.[1] ?? '', html: html.join('\n'), sources: refs.length, list };
}

/* ---------- Pieces ---------- */
const NAV = [['/', 'Notes'], ['/forecasts.html', 'Forecasts'], ['/method.html', 'Method']];
const logo = read('content/wordmark.svg').replace(/<svg /, '<svg class="logo" ').replace(/#0a0a0f/gi, 'currentColor');
function page({ path, title, description, body, type = 'website', head = '' }) {
  const url = URL_BASE + (path === '/index.html' ? '/' : path);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="${type}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${url}">
<meta property="og:site_name" content="NomosX">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#0a0a0f">
<link rel="icon" href="/assets/favicon.svg">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png">
<link rel="alternate" type="application/atom+xml" title="NomosX notes" href="/feed.xml">
<link rel="stylesheet" href="/assets/site.css">
${head}</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar"><div class="in">
<a href="/" aria-label="NomosX home">${logo}</a>
<nav aria-label="Main">${NAV.map(([h, l]) => `<a href="${h}"${h === (path === '/index.html' ? '/' : path) ? ' aria-current="page"' : ''}>${l}</a>`).join('')}</nav>
</div></header>
${body}
<footer class="foot"><div class="in">
<p>NomosX is a think tank that works with AI models. Its notes are free to read.</p>
<p><a href="/feed.xml">Feed</a><a href="${REPO}/issues">Report an error</a><a href="/method.html#publisher">Publisher</a></p>
</div></footer>
</body>
</html>
`;
}
const scale = s => `<figure class="odds">
<div class="track" aria-hidden="true">${s.map((x, i) => `<span class="s${i}" style="flex-grow:${x.p}"></span>`).join('')}</div>
<ol>${s.map((x, i) => `<li><span class="key s${i}"></span><strong>${x.p}%</strong> <b>${esc(x.name)}.</b> ${esc(x.text)}</li>`).join('')}</ol>
</figure>`;

/* ---------- Build ---------- */
export function build() {
  const notes = JSON.parse(read('content/notes.json')).sort((a, b) => b.date.localeCompare(a.date)).map(n => {
    const md = read(`content/notes/${n.slug}.md`);
    const sha = createHash('sha256').update(md).digest('hex');
    if (sha !== n.sha256) throw new Error(`${n.slug}: this text is not the audited one (${sha.slice(0, 12)})`);
    if (n.scenarios.reduce((s, x) => s + x.p, 0) !== 100) throw new Error(`${n.slug}: scenarios do not add up to 100`);
    return { ...n, ...renderNote(md), url: `/notes/${n.slug}.html` };
  });
  rmSync(DIST, { recursive: true, force: true });
  mkdirSync(join(DIST, 'notes'), { recursive: true });
  cpSync(join(ROOT, 'assets'), join(DIST, 'assets'), { recursive: true });
  const out = (path, content) => writeFileSync(join(DIST, path), content);

  const [lead, ...older] = notes;
  out('index.html', page({
    path: '/index.html', title: 'NomosX | Where things are heading, with a date and a probability',
    description: `NomosX publishes forward-looking notes. Each one takes a position, gives it a probability and a deadline, and shows its sources. Latest: ${lead.title}.`,
    body: `<main id="main">
<section class="hero"><div class="in">
<p class="when">${longDate(lead.date)}, ${esc(lead.region)}</p>
<h1><a href="${lead.url}">${esc(lead.title)}</a></h1>
<p class="lede">${esc(lead.summary)}</p>
<p class="ask">What happens by ${longDate(lead.forecast.due)}</p>
${scale(lead.scenarios)}
<p><a class="go" href="${lead.url}">Read the note</a> <span class="meta">${lead.sources} sources</span></p>
</div></section>
<section class="in stance">
<h2>We say where things are heading, and we can be proved wrong.</h2>
<p>Most analysis explains what just happened. Each NomosX note takes a position on what comes next, gives it a probability and a deadline, and lists every source. When the deadline passes, the result goes on the <a href="/forecasts.html">forecast record</a>, right or wrong.</p>
</section>
${older.length ? `<section class="in"><h2>Earlier notes</h2><ul class="list">${older.map(n => `<li><time datetime="${n.date}">${longDate(n.date)}</time><a href="${n.url}">${esc(n.title)}</a><p>${esc(n.summary)}</p></li>`).join('')}</ul></section>` : ''}
</main>`,
  }));

  for (const n of notes) out(`notes/${n.slug}.html`, page({
    path: n.url, title: `${n.title} | NomosX`, type: 'article', description: `${n.forecast.claim} ${n.forecast.likelihood}. ${n.sources} sources.`,
    head: `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Article', headline: n.title, datePublished: n.date, author: { '@type': 'Organization', name: 'NomosX' }, publisher: { '@type': 'Organization', name: 'NomosX' }, mainEntityOfPage: URL_BASE + n.url }).replace(/</g, '\\u003c')}</script>\n`,
    body: `<main id="main" class="note">
<article>
<h1>${esc(n.title)}</h1>
${n.html}
<h2 id="sources">Sources</h2>
<ol class="sources">${n.list}</ol>
<p class="origin">${esc(n.origin)}</p>
</article>
</main>`,
  }));

  const settled = notes.filter(n => n.forecast.outcome !== null);
  out('forecasts.html', page({
    path: '/forecasts.html', title: 'Forecast record | NomosX', description: 'The forecasts published by NomosX since 30 December 2026, with their probability, deadline and result.',
    body: `<main id="main" class="in text">
<h1>Forecast record</h1>
<p>Since 30 December 2026, every forecast we publish is listed here on the same day and stays here. ${settled.length ? `${settled.length} of ${notes.length} have reached their deadline.` : 'None has reached its deadline yet, so we make no claim about our accuracy.'}</p>
<div class="table"><table>
<thead><tr><th scope="col">Forecast</th><th scope="col">Our estimate</th><th scope="col">Deadline</th><th scope="col">Result</th></tr></thead>
<tbody>${notes.map(n => `<tr><td data-label="Forecast"><a href="${n.url}">${esc(n.forecast.claim)}</a></td><td data-label="Our estimate">${esc(n.forecast.likelihood)}</td><td data-label="Deadline">${longDate(n.forecast.due)}</td><td data-label="Result">${n.forecast.outcome === null ? 'Open' : esc(n.forecast.outcome)}</td></tr>`).join('')}</tbody>
</table></div>
<h2>How we count</h2>
<p>A forecast is settled on its deadline, using public evidence. Being right once proves little: an 80% forecast should fail one time in five. The record means something once it holds enough settled forecasts to compare our probabilities with what happened.</p>
</main>`,
  }));

  out('method.html', page({
    path: '/method.html', title: 'Method | NomosX', description: 'How a NomosX note is researched, checked and published, and what it cannot do.',
    body: `<main id="main" class="in text">
<h1>Method</h1>
<p>Our notes are researched, drafted and checked with AI models. Here is what that means in practice.</p>
<h2>Before publication</h2>
<ul>
<li><strong>Facts carry a source.</strong> A number in brackets leads to the document. A sentence without a number is our own analysis.</li>
<li><strong>Sources are labelled.</strong> Each one is marked as an official document, research, a survey or press, so you can weigh it yourself.</li>
<li><strong>The opposing case is in the note.</strong> We set out the strongest facts against our view and say why we still hold it.</li>
<li><strong>Several models check the text.</strong> The model that writes a note never has the last word on it.</li>
<li><strong>A person decides.</strong> No note goes online without an explicit decision by the publisher.</li>
</ul>
<h2>After publication</h2>
<p>A note is never updated. Events after its date belong in a new note. If a published fact proves wrong, <a href="${REPO}/issues">tell us</a> and we will publish a correction.</p>
<h2>What to be careful about</h2>
<p>Probabilities are judgements, not measurements. Models can miss a source or misread one, and checks reduce that risk without removing it. Follow the links before you rely on a point that matters to you.</p>
<h2 id="publisher">Publisher</h2>
<p>NomosX is published by its founder. The site is hosted by Netlify, Inc., San Francisco, United States. It sets no cookies and runs no analytics.</p>
</main>`,
  }));

  out('404.html', page({
    path: '/404.html', title: 'Page not found | NomosX', description: 'This page does not exist.', head: '<meta name="robots" content="noindex">\n',
    body: '<main id="main" class="in text"><h1>This page does not exist</h1><p>The site was rebuilt and older addresses were retired. <a href="/">Go to the notes</a>.</p></main>',
  }));

  out('feed.xml', `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>NomosX</title><id>${URL_BASE}/</id><link href="${URL_BASE}/"/><link rel="self" href="${URL_BASE}/feed.xml"/><updated>${lead.date}T08:00:00Z</updated><author><name>NomosX</name></author>
${notes.map(n => `<entry><title>${esc(n.title)}</title><id>${URL_BASE}${n.url}</id><link href="${URL_BASE}${n.url}"/><updated>${n.date}T08:00:00Z</updated><summary>${esc(n.summary)}</summary></entry>`).join('\n')}
</feed>
`);
  out('sitemap.xml', `<?xml version="1.0" encoding="utf-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${['/', '/forecasts.html', '/method.html', ...notes.map(n => n.url)].map(u => `<url><loc>${URL_BASE}${u}</loc></url>`).join('')}</urlset>\n`);
  out('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${URL_BASE}/sitemap.xml\n`);
  // The former app left a service worker in visitors' browsers: this one removes it.
  out('sw.js', "self.addEventListener('install',()=>self.skipWaiting());self.addEventListener('activate',e=>e.waitUntil((async()=>{for(const k of await caches.keys())await caches.delete(k);await self.registration.unregister();for(const c of await self.clients.matchAll({type:'window'}))c.navigate(c.url)})()));\n");
  out('_headers', "/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n  Content-Security-Policy: default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; script-src 'self'; worker-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\n/assets/*\n  Cache-Control: public, max-age=86400\n");
  return notes.length;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(`site built: ${build()} note(s) in ${DIST}`);
