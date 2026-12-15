// Console radar P0 v2 — collecteur complet, DB native prisma, 15s
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.local') });
const fs = require('fs');
const path = require('path');
const http = require('http');
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const ROOT = path.join(__dirname, '..');
const LOGS = path.join(ROOT, 'logs');
const OUT = path.join(ROOT, 'monitor-status.json');

const state = { costSeries: [], llmSeries: [], boot: Date.now() };

function latestRadarLog() {
  try {
    // v10+ sort BEFORE v9 lexicographically ('1' < '9') — string sort sticks
    // on v9 forever. Sort by mtime: the freshest log is the live run.
    const files = fs.readdirSync(LOGS).filter(f => f.startsWith('radar-p0v'))
      .map(f => ({ f, mt: fs.statSync(path.join(LOGS, f)).mtimeMs }))
      .sort((a, b) => a.mt - b.mt)
      .map(x => x.f);
    return files.length ? path.join(LOGS, files[files.length - 1]) : null;
  } catch (e) { return null; }
}

function parseLog(content) {
  const lines = content.split('\n');
  const ev = {
    outcomes: [], retrieval: {}, rerank: { scanned: 0, belowFloor: 0, tangential: 0, grayZone: 0 },
    llm: { calls: 0, errors: 0, costSum: 0, byModel: {}, errorTypes: {} },
    indexTimeouts: 0, phases: [], questionGate: { held: 0, reformulated: 0, accepted: 0 },
  };
  let curTopic = null;
  for (const ln of lines) {
    // outcomes
    if (ln.includes('── OUTCOME:')) { curTopic = { topic: ln.replace(/.*OUTCOME:\s*/, '').replace(/^"|"$/g, '').slice(0, 90), status: 'en cours', cost: 0, trust: null, words: null, duration: null }; ev.outcomes.push(curTopic); }
    if (curTopic) {
      if (/^\s*Status:/.test(ln)) curTopic.status = ln.replace(/.*Status:\s*/, '').trim();
      const cm = ln.match(/Cost:\s*\$([\d.]+)/); if (cm) curTopic.cost = parseFloat(cm[1]);
      const tm = ln.match(/Trust:\s*(\d+)/); if (tm) curTopic.trust = parseInt(tm[1], 10);
      const wm = ln.match(/Words:\s*(\d+)/); if (wm) curTopic.words = parseInt(wm[1], 10);
      const dm = ln.match(/Duration:\s*([\d.]+)s/); if (dm) curTopic.duration = parseFloat(dm[1]);
      const em = ln.match(/Error:\s*(.{0,110})/); if (em) curTopic.error = em[1];
    }
    // retrieval par provider
    const pv = ln.match(/\[(\w[\w-]*)\] Found (\d+) papers/); if (pv) { ev.retrieval[pv[1]] = (ev.retrieval[pv[1]] || 0) + parseInt(pv[2], 10); }
    // reranker P0
    if (/rerankRelevancePass|rerank-screen|reranker scored/i.test(ln)) ev.rerank.scanned++;
    const bf = ln.match(/(\d+)\s*(?:sources?\s*)?(?:below|sous)/i); if (/belowFloor|rejectedBelowFloor/i.test(ln)) ev.rerank.belowFloor += bf ? parseInt(bf[1], 10) : 1;
    if (/tangential/i.test(ln) && /reject|drop|exclu/i.test(ln)) ev.rerank.tangential++;
    if (/gray.?zone/i.test(ln)) ev.rerank.grayZone++;
    // LLM
    const ok = ln.match(/✅\s*([\w./-]+)\s*\[(\w+)\][^$]*\$([\d.]+)/);
    if (ok) { ev.llm.calls++; ev.llm.costSum += parseFloat(ok[3]); const k = ok[1]; ev.llm.byModel[k] = ev.llm.byModel[k] || { calls: 0, cost: 0 }; ev.llm.byModel[k].calls++; ev.llm.byModel[k].cost += parseFloat(ok[3]); }
    const err = ln.match(/❌\s*(\w[\w./-]*) failed for task "([^"]+)":\s*(\d+ [^(\n]{0,40})/);
    if (err) { ev.llm.errors++; const k = err[1] + ' ' + err[3].trim(); ev.llm.errorTypes[k] = (ev.llm.errorTypes[k] || 0) + 1; }
    // index timeouts — le KPI critique
    if (/nomosx-index: call deadline/.test(ln)) ev.indexTimeouts++;
    // question gate
    if (/QUESTION-GATE.*HELD/i.test(ln)) ev.questionGate.held++;
    if (/reformulation/i.test(ln)) ev.questionGate.reformulated++;
    // phases
    const ph = ln.match(/PHASE \d:?\s*[^\n]{0,60}/); if (ph && !ev.phases.includes(ph[0].trim())) ev.phases.push(ph[0].trim());
  }
  ev.tail = lines.filter(l => l.trim() && l.length > 8 && !/^\s*[{}[\]\"']/.test(l)).slice(-14).map(l => l.replace(/\s+/g, ' ').slice(0, 135));
  const started = (content.match(/Started:\s*(\S+)/) || [])[1] || null;
  ev.llm.costSum = Math.round(ev.llm.costSum * 10000) / 10000;

  // ── PIPELINE STAGE AGENT — appreciates each step, not raw logs ──
  const STAGES = [
    { id: 'question',  label: 'Question-gate', re: /QUESTION-GATE|QUESTION-VERIFY/ },
    { id: 'preflight', label: 'Preflight',     re: /PREFLIGHT/ },
    { id: 'scout',     label: 'Scout',         re: /SCOUT\]|✅ SCOUT|scout.*sources/i },
    { id: 'rank',      label: 'Rank',          re: /ENHANCED RANK|RANK:/ },
    { id: 'reader',    label: 'Reader',        re: /reader_v3|READER/ },
    { id: 'analyst',   label: 'Analyste',      re: /Analyst V3\] PASS/ },
    { id: 'critic',    label: 'Critic',        re: /CRITIC:|SelfCorrect/ },
    { id: 'editorial', label: 'Éditorial',     re: /EDITORIAL V2|harvard_council|devil/i },
    { id: 'judge',     label: 'Juges opus',    re: /final_judge|elenchus|stress_test/ },
    { id: 'gate',      label: 'Gate final',    re: /Gate: decision|Persisting publication/ },
  ];
  const seen = {}; let furthest = -1;
  const criticScores = []; const passes = new Set();
  lines.forEach((ln) => {
    STAGES.forEach((st, idx) => {
      if (st.re.test(ln)) {
        if (!seen[st.id]) seen[st.id] = { hits: 0, firstIdx: idx };
        seen[st.id].hits++;
        if (idx > furthest) furthest = idx;
      }
    });
    const cm = ln.match(/CRITIC: verdict=(\w+), score=(\d+)/);
    if (cm) criticScores.push({ verdict: cm[1], score: +cm[2] });
    const pm = ln.match(/Analyst V3\] PASS (\d)/);
    if (pm) passes.add(pm[1]);
  });
  const stageList = STAGES.map((st, idx) => ({
    id: st.id, label: st.label,
    state: idx < furthest ? 'done' : idx === furthest ? 'active' : 'pending',
    hits: seen[st.id]?.hits ?? 0,
  }));

  // — assessment intelligence: rule-based expert reading of the signals —
  const notes = []; let tone = 'ok';
  const lastCritic = criticScores[criticScores.length - 1];
  if (lastCritic) {
    if (lastCritic.score < 40) { notes.push(`Critic exigeant (score ${lastCritic.score}, verdict ${lastCritic.verdict}) — fragilités réelles détectées, réparation en cours : comportement normal d'une équipe exigeante, pas une panne`); tone = 'warn'; }
    else notes.push(`Critic satisfaisant (score ${lastCritic.score}) — la note tient la route`);
  }
  if (passes.size >= 3) notes.push('Analyste 3/3 passes — extraction profonde complète');
  else if (passes.size > 0) notes.push(`Analyste en cours (passes ${[...passes].sort().join(',')})`);
  if ((ev.rerank.belowFloor ?? 0) > 10) notes.push(`${ev.rerank.belowFloor} sources hors-sujet écartées à coût nul par le reranker — le filtre P0 fait son travail`);
  if (ev.indexTimeouts > 0) { notes.push(`⚠ ${ev.indexTimeouts} timeout(s) index — surveiller`); tone = 'alert'; }
  if (furthest >= 7) notes.push('Phase des juges — claude-opus statue, est la signature qualité finale');
  if (ev.llm.costSum > 2) { notes.push(`Coût élevé ($${ev.llm.costSum}) — au-delà de la norme par sujet`); if (tone==='ok') tone='warn'; }
  if (!notes.length) notes.push('Phase amont — le funnel sélectionne et vérifie les sujets');
  ev.pipeline = {
    stages: stageList,
    furthest: furthest >= 0 ? STAGES[furthest].label : 'dispatch',
    pct: furthest >= 0 ? Math.round(((furthest + 1) / STAGES.length) * 100) : 0,
    notes, tone,
  };

  return { ...ev, started, lines: lines.length };
}

function embedHealth() {
  return new Promise(res => {
    const rq = http.get('http://127.0.0.1:8090/healthz', { timeout: 3000 }, r => res(r.statusCode === 200 ? 'up' : 'loading'));
    rq.on('error', () => res('down')); rq.on('timeout', () => { rq.destroy(); res('down'); });
  });
}

async function tick() {
  try {
    const logFile = latestRadarLog();
    const content = logFile ? fs.readFileSync(logFile, 'utf8') : '';
    const parsed = parseLog(content);
    const [cacheRow] = await prisma.$queryRawUnsafe('SELECT count(*)::int c FROM public.source_lexical_cache');
    const [srcRow] = await prisma.$queryRawUnsafe('SELECT count(*)::int c FROM "Source"');
    const [pubRow] = await prisma.$queryRawUnsafe(`SELECT count(*)::int c FROM "ThinkTankPublication" WHERE "createdAt" >= '2026-12-13'`);
    const embed = await embedHealth();
    const now = Date.now();
    state.costSeries.push({ t: now, v: parsed.llm.costSum });
    state.llmSeries.push({ t: now, v: parsed.llm.calls });
    if (state.costSeries.length > 240) state.costSeries.shift();
    if (state.llmSeries.length > 240) state.llmSeries.shift();
    const st = {
      ts: new Date().toISOString(),
      logFile: logFile ? path.basename(logFile) : null,
      cache: { count: cacheRow.c, total: srcRow.c, pct: Math.round(1000 * cacheRow.c / srcRow.c) / 10 },
      embed, pubsToday: pubRow.c,
      costSeries: state.costSeries, llmSeries: state.llmSeries,
      ...parsed,
    };
    fs.writeFileSync(OUT, JSON.stringify(st));
  } catch (e) { fs.writeFileSync(path.join(ROOT, 'logs', 'monitor-error.log'), String(e.stack || e)); }
}
tick();
setInterval(tick, 15000);
console.log('monitor v2 running');
