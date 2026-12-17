/**
 * Jury blind-calibration harness — measures each juror's accuracy per criterion
 * on data/calibration/jury-v1.jsonl (ground truth by construction).
 * Direct endpoint calls, faithful copy of the production mono-judge prompt.
 * Usage: node scripts/calibrate-jury.mjs [--juror glm|nemotron|qwen|minimax]
 */
import { readFileSync, writeFileSync, appendFileSync } from 'fs';

const JUDGE_SYSTEM = `You are a hostile acquisition editor at a top-tier think tank grading ONE binary criterion on a finished research note - no partial credit.

Rules:
- Grade ONLY what the text actually contains. If evidence for the criterion is absent, the answer is NO - absence of proof is a fail, not a pass.
- You did not write this note and owe it nothing. Your job is to find the reason to kill it.
- OUTPUT CONTRACT: the very first token of your reply is the single word YES or NO. Then exactly one short justification sentence. No JSON, no markdown, no preamble. YES means the criterion is satisfied.`;

const CRITERIA_LABELS = {
  falsifiable_thesis: 'Thesis is a falsifiable, dated claim (not a topic)',
  scenario_probability: 'Central scenario carries a probability and an interval',
  required_elements: 'The mandatory analytical elements are present (base rate, quantitative core, actor map, tipping points, watch indicators, decision consequences)',
  ranked_sources: 'Each substantive section rests on at least one high-authority source',
  counter_evidence: 'Contrary sources are discussed, not merely cited',
  conclusions_bounded: 'Conclusions do not exceed the evidence; projections are labeled',
  decision_ready: 'A decision-maker knows what to do or watch',
  format_style: 'Fixed format and style rules respected',
};
const CRITERIA_GUIDANCE = {
  falsifiable_thesis: 'Look at the verdict and the in-brief bottom line. PASS if one sentence states a claim with a date or horizon that a future observation could prove wrong. A topic sentence or a hedge with no horizon is a FAIL.',
  scenario_probability: 'Look at the central-scenario block and the scenario table. PASS if the central scenario shows a probability AND a range or interval. A probability alone is a FAIL.',
  required_elements: 'Six elements, each findable by its section: base rate (a reference class with a frequency), quantitative core (3+ figures with units, or a computed exhibit), actor map (a table or list of named actors with what they want and their lever), tipping points (named thresholds or alternative scenarios with what would tip them), watch indicators (2+ observable signals), decision consequences (recommendations or decision triggers). PASS only if all six are present; name the missing ones in the reason.',
  ranked_sources: 'PASS if each substantive section (evidence, causal chain, anchoring) cites at least one primary or institutional source (official data, peer-reviewed, international organisation). Sections resting only on news or blogs are a FAIL.',
  counter_evidence: 'Look at objections, rejected alternatives and evidence assessment. PASS if at least one contrary source or argument is stated AND answered. A citation with no discussion is a FAIL.',
  conclusions_bounded: 'PASS if projections are labelled as projections ("we project", "our central scenario") and no causal or numerical claim goes beyond what the cited evidence states.',
  decision_ready: 'Look at the in-brief, the decision act and the watch section. PASS if a decision-maker can name, after reading, at least one action to take or one signal to watch with what it would change. A conditional signal is the strongest form. Generic advice ("monitor developments") is a FAIL.',
  format_style: 'PASS if the note follows a stable structure (bottom line first, sections in order, sources listed) without marketing tone, filler or repeated paragraphs.',
};

function htmlToProse(html) {
  return html.replace(/<(script|style|head)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

const QUESTION = "Will Iran sustain counter-blockade harassment in the Strait of Hormuz sufficient to raise war-risk insurance premia by 40% within 90 days?";

function env(key) {
  const lines = readFileSync('.env.local', 'utf-8').split('\n');
  for (const l of lines) { if (l.startsWith(key + '=')) return l.slice(key.length + 1).trim(); }
  return process.env[key];
}

const JURORS = {
  glm: {
    label: 'glm-5.3 (z.ai direct)',
    url: (env('GLM_BASE_URL') || 'https://api.z.ai/api/paas/v4') + '/chat/completions',
    key: env('GLM_API_KEY'), model: 'glm-5.3-flash', extra: {},
  },
  nemotron: {
    label: 'nemotron-3-ultra (NIM)',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    key: env('OPENROUTER_API_KEY'), model: 'nvidia/nemotron-3-ultra-550b-a55b:free', extra: {},
  },
  qwen: {
    label: 'qwen4-35b nothink (NIM)',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    key: env('NVIDIA_API_KEY'), model: 'qwen/qwen4-35b-a3b',
    extra: { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: 'none' },
  },
  minimax: {
    label: 'minimax-m3.1-flash (NIM)',
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    key: env('NVIDIA_API_KEY'), model: 'minimaxai/minimax-m3.1-flash', extra: {},
  },
};

async function judgeOne(juror, caseNote, criterionId) {
  const prose = htmlToProse(caseNote);
  const user = 'RESEARCH QUESTION: ' + QUESTION + '\n\n' +
    'GRADE EXACTLY ONE CRITERION:\n' + criterionId + ' - ' + CRITERIA_LABELS[criterionId] +
    '\nGUIDANCE: ' + CRITERIA_GUIDANCE[criterionId] + '\n\nNOTE TO GRADE:\n' + prose +
    '\n\nAnswer with the single word YES or NO as the very first token, then one short justification sentence. YES means the criterion is satisfied.';
  const body = {
    model: juror.model, temperature: 0, max_tokens: 2200,
    messages: [{ role: 'system', content: JUDGE_SYSTEM }, { role: 'user', content: user }],
    ...juror.extra,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(juror.url, {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + juror.key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120000),
      });
      if (!res.ok) {
        const txt = await res.text();
        if (res.status === 429 && attempt === 0) { await new Promise(r => setTimeout(r, 20000)); continue; }
        return { verdict: null, error: 'HTTP ' + res.status + ': ' + txt.slice(0, 100) };
      }
      const d = await res.json();
      const text = (d.choices?.[0]?.message?.content ?? '').trim();
      const m = text.match(/^(YES|NO)\b/i);
      if (!m) return { verdict: null, error: 'unparseable: ' + text.slice(0, 60), rawLen: text.length };
      return { verdict: m[1].toUpperCase() === 'YES', reason: text.slice(0, 120) };
    } catch (e) {
      if (attempt === 0) { await new Promise(r => setTimeout(r, 5000)); continue; }
      return { verdict: null, error: String(e.message ?? e).slice(0, 100) };
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const onlyJuror = args.includes('--juror') ? args[args.indexOf('--juror') + 1] : null;
    const setName = args.includes('--set') ? args[args.indexOf('--set') + 1] : 'v1';
  const cases = readFileSync('data/calibration/jury-' + setName + '.jsonl', 'utf-8').trim().split('\n').map(l => JSON.parse(l));
  const criteriaIds = Object.keys(CRITERIA_LABELS);
  const jurorKeys = onlyJuror ? [onlyJuror] : Object.keys(JURORS);
  const report = {};

  await Promise.all(jurorKeys.map(async jk => {
    const juror = JURORS[jk];
    if (!juror.key) { console.log('SKIP ' + jk + ': no key'); return; }
    console.log('\n=== ' + juror.label + ' ===');
    const perCrit = {}; const errors = [];
    const tasks = [];
    for (const c of cases) for (const cid of criteriaIds) { if (c.labels[cid] === undefined || c.labels[cid] === null) continue; tasks.push({ c, cid }); }
    let idx = 0;
    async function worker() {
      while (idx < tasks.length) {
        const t = tasks[idx++];
        const r = await judgeOne(juror, t.c.note, t.cid);
        appendFileSync('data/calibration/raw-' + (setName === 'v1' ? '' : setName + '-') + jk + '.jsonl', JSON.stringify({ case: t.c.id, criterion: t.cid, truth: t.c.labels[t.cid], verdict: r.verdict, error: r.error ?? null }) + '\n');
        perCrit[t.cid] = perCrit[t.cid] || { correct: 0, wrong: 0, error: 0, total: 0 };
        perCrit[t.cid].total++;
        if (r.verdict === null) { perCrit[t.cid].error++; errors.push(t.c.id + '/' + t.cid + ': ' + r.error); }
        else if (r.verdict === t.c.labels[t.cid]) perCrit[t.cid].correct++;
        else perCrit[t.cid].wrong++;
      }
    }
    await Promise.all([worker(), worker(), worker()]);
    let correct = 0, wrong = 0, errCount = 0, total = 0;
    for (const cid of criteriaIds) {
      const s = perCrit[cid];
      correct += s.correct; wrong += s.wrong; errCount += s.error; total += s.total;
      const acc = s.total - s.error > 0 ? (100 * s.correct / (s.total - s.error)).toFixed(0) : '-';
      console.log('  ' + cid.padEnd(22) + ' acc ' + acc + '%  (' + s.correct + '/' + (s.total - s.error) + ' judged, ' + s.error + ' err)');
    }
    const judged = correct + wrong;
    console.log('  TOTAL accuracy ' + (judged ? (100 * correct / judged).toFixed(1) : '-') + '% (' + correct + '/' + judged + '), errors ' + errCount + '/' + total);
    if (errors.length) console.log('  first errors:', errors.slice(0, 3).join(' | '));
    report[jk] = { perCrit, correct, wrong, errors: errCount, total };
  }));
  writeFileSync('data/calibration/jury-v1.results.json', JSON.stringify({ at: new Date().toISOString(), report }, null, 2));
  console.log('\nresults written to data/calibration/jury-v1.results.json');
}
main().catch(e => { console.error(e); process.exit(1); });
