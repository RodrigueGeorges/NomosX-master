/**
 * Position-first brief renderer — Editorial V2 public format.
 *
 * The NomosX DNA: "From Chaos to Nomos" — every report performs the movement
 * from disorder to order. The 4-act structure maps to our method:
 *   I.   The Question   (Map)     — define the question, show the chaos
 *   II.  The Evidence   (Confront)— our position, the evidence, the counter-argument
 *   III. The Futures    (Quantify)— scenarios as narratives, not bullet points
 *   IV.  The Decision   (Decide)  — a position worth defending, with the receipts
 *
 * The voice is NomosX: positions not opinions, confident but not dogmatic,
 * literary but not decorative, anti-novlangue, skin in the game.
 * Style profiles (Montaigne, France Stratégie, Harvard, etc.) adapt the TONE;
 * the DNA is constant.
 *
 * Inspired by: The Economist (prose rhythm), Montaigne (essayistic skepticism),
 * Atlantic Council (narrative scenarios), Isaiah Berlin (metaphorical precision),
 * Raymond Aron (French clarity + Anglo-Saxon rigor).
 */

import { formatAPA, renderAPAHtml } from './pipeline-types';
import type { PositionFirstBriefInput, CentralScenarioDecision } from './editorial-types';
import { collisionLabel, dimensionsFromClassification, resolveCentralScenario } from './editorial-types';
import { POSITION_FIRST_BRIEF_CSS } from './position-first-brief.css';
import { dedupeCitations } from './strategic-report-renderer';
import { getPublicationFormat } from '../publication-formats';

function esc(s: string): string {
  return String(s || '').replace(/[&<>"']/g, (m) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[m] as string)
  );
}

/**
 * Strip ALL citation markers from a string — used for narrative elements
 * that should never contain citations: act titles, through-lines, eyebrows,
 * section labels. These are editorial/narrative voice, not academic claims.
 *
 * Strips both raw [SRC-N] tags and rendered <sup class="cite">...</sup> tags.
 */
function stripCitations(s: string): string {
  return String(s || '')
    // Remove rendered <sup class="cite">...</sup> tags (with optional attributes)
    .replace(/<sup\b[^>]*class="[^"]*cite[^"]*"[^>]*>[\s\S]*?<\/sup>/gi, '')
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
    // Remove raw [SRC-N] tags (single or comma-separated)
    .replace(/\[SRC-\d+(?:\s*,\s*SRC-\d+)*\]/gi, '')
    // Remove (SRC-N, SRC-M) parenthetical citations
    .replace(/\(SRC-\d+(?:\s*,\s*SRC-\d+)*\)/gi, '')
    // Clean up trailing whitespace left by removed citations
    .replace(/\s+([.,;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function replaceCitations(text: string, sourceCount?: number): string {
  let normalized = text
    // Bracket-comma multi-citations "[SRC-7, SRC-19]" → "[SRC-7][SRC-19]".
    // MUST run before the bare-SRC pass: without it, "(?!\])" backtracks
    // "SRC-19]" to "SRC-1" + orphan "9]" — observed live as
    // "[SRC-7, <sup>1</sup>9]" corrupting the rendered rationale.
    .replace(/\[SRC-\d+(?:\s*,\s*SRC-\d+)*\]/g, (m) =>
      (m.match(/SRC-\d+/g) ?? []).map(r => `[${r}]`).join(''))
    .replace(/\(SRC-(\d+)(?:\s*,\s*SRC-(\d+))*\)/g, (match, ...nums) => {
      const refs = match.match(/SRC-(\d+)/g) || [];
      return refs.map(r => `[${r}]`).join('');
    })
    .replace(/(?<!\[)SRC-(\d+)(?!\])/g, '[SRC-$1]');
  // Deduplicate before rendering so [SRC-13][SRC-13] doesn't render as "1313".
  normalized = dedupeCitations(normalized);
  // Fix broken abbreviations: "e [SRC-N] g." → "e.g. [SRC-N]"
  // LLM sometimes inserts citations inside common abbreviations
  normalized = normalized
    .replace(/\be\s*\[SRC-(\d+)\]\s*g\./gi, 'e.g. [SRC-$1]')
    .replace(/\bi\s*\[SRC-(\d+)\]\s*e\./gi, 'i.e. [SRC-$1]')
    // Fix geopolitical abbreviations: "U [SRC-N] S." → "U.S. [SRC-N]"
    .replace(/\bU\s*\[SRC-(\d+)\]\s*S\./g, 'U.S. [SRC-$1]')
    .replace(/\bE\s*\[SRC-(\d+)\]\s*U\./g, 'E.U. [SRC-$1]')
    .replace(/\bU\s*\[SRC-(\d+)\]\s*K\./g, 'U.K. [SRC-$1]')
    .replace(/\bU\s*\[SRC-(\d+)\]\s*N\./g, 'U.N. [SRC-$1]')
    .replace(/\bP\s*\[SRC-(\d+)\]\s*R\./g, 'P.R. [SRC-$1]')
    // General fix: single capital letter + citation + single capital letter + period
    .replace(/\b([A-Z])\s*\[SRC-(\d+)\]\s*([A-Z]\.)/g, '$1$3 [SRC-$2]')
    .replace(/\be\s*<sup[^>]*>.*?<\/sup>\s*g\./gi, 'e.g.')
    .replace(/\bi\s*<sup[^>]*>.*?<\/sup>\s*e\./gi, 'i.e.')
    // Remove [LIVE-DATA] placeholders that LLM left in text
    .replace(/\[LIVE-DATA\]/gi, '');
  return normalized.replace(/\[SRC-(\d+)\]/g, (_, n) => {
    const num = parseInt(n, 10);
    if (sourceCount && (num < 1 || num > sourceCount)) {
      return ''; // Remove out-of-range citation
    }
    return `<sup class="cite"><a href="#ref-${n}" title="Source ${n}">${n}</a></sup>`;
  });
}

const ACTOR_POSITION_LABEL: Record<string, [string, string]> = {
  supports: ['Supports', 'Favorable'],
  opposes: ['Opposes', 'Opposé'],
  ambivalent: ['Ambivalent', 'Ambivalent'],
};

/** Actor map table — rendered only from well-formed entries (≥2 named
 *  actors with a stake and a lever); anything thinner renders nothing. */
export function renderActorMap(raw: unknown, sourceCount: number, french = false): string {
  if (!Array.isArray(raw)) return '';
  const rows = raw
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map(a => ({
      actor: String(a.actor ?? '').trim(),
      stake: String(a.stake ?? '').trim(),
      leverage: String(a.leverage ?? '').trim(),
      position: String(a.position ?? '').trim().toLowerCase(),
      commitment: String(a.commitment ?? '').trim(),
    }))
    .filter(a => a.actor.length > 1 && a.stake.length > 3 && a.leverage.length > 3)
    .slice(0, 6);
  if (rows.length < 2) return '';
  const h = french
    ? ['Acteur', 'Ce qu\'il veut', 'Levier', 'Position', 'Engagement']
    : ['Actor', 'Stake', 'Lever', 'Stance', 'Commitment'];
  const body = rows.map(r => {
    const pos = ACTOR_POSITION_LABEL[r.position]?.[french ? 1 : 0] ?? esc(r.position || '—');
    return `<tr><td><strong>${esc(r.actor)}</strong></td><td>${replaceCitations(esc(r.stake), sourceCount)}</td><td>${replaceCitations(esc(r.leverage), sourceCount)}</td><td>${pos}</td><td>${replaceCitations(esc(r.commitment || '—'), sourceCount)}</td></tr>`;
  }).join('');
  return `<section class="nx-block actor-map"><p class="nx-eyebrow" data-no-cite>${french ? 'Carte des acteurs' : 'Actor map'}</p><table class="actor-map-table"><thead><tr>${h.map(x => `<th data-no-cite>${x}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></section>`;
}

function renderParagraphs(text: string, sourceCount?: number): string {
  if (!text) return '';
  return String(text)
    .split(/\n\n+/)
    .filter(Boolean)
    .map((p) => `<p>${replaceCitations(esc(p).replace(/\n/g, '<br>'), sourceCount)}</p>`)
    .join('\n');
}

/**
 * Render a list of strings as flowing prose instead of bullet points.
 * Each item becomes a sentence in a paragraph, connected by transitions.
 * Falls back to bullets if items are too short for prose.
 */
function renderAsProse(items: string[], sourceCount?: number): string {
  if (!items || items.length === 0) return '';
  // If items are long enough (60+ chars), render as connected prose
  const longItems = items.filter(i => i.length > 60);
  if (longItems.length >= 2) {
    const rendered = items.map(item => replaceCitations(esc(item), sourceCount));
    return `<p>${rendered.join(' ')}</p>`;
  }
  // Short items — keep as bullets
  return `<ul>${items.map((item) => `<li>${replaceCitations(esc(item), sourceCount)}</li>`).join('')}</ul>`;
}

const CSS = `<style>${POSITION_FIRST_BRIEF_CSS}</style>`;

export interface CentralScenarioLabels {
  title: string; why: string; horizon: string; implications: string; revision: string; confidence: string;
}

/**
 * Probability badge honesty gate (run-11 DA killShot): a numeric percentage
 * is only shown when it comes from a calibrated source — the swarm election
 * (empiricalProbability, pinned by pinScenariosToCells) or the Delphi
 * calibrated estimate. Analyst-written "58%" strings are uncalibrated
 * guesses and collapse to "not established"; qualitative labels pass
 * through unchanged.
 */
function scenarioProbLabel(s: { probability?: unknown; empiricalProbability?: unknown; calibratedProbability?: unknown }): string {
  for (const v of [s.empiricalProbability, s.calibratedProbability]) {
    if (typeof v === 'number' && Number.isFinite(v)) return `${Math.round(v * 100)}%`;
  }
  const p = String(s.probability ?? '').trim();
  if (p && !/^\d/.test(p)) return p;
  return 'not established';
}

/**
 * Render the single central-scenario block. Shared by the renderer and the
 * revision controller — the gate requires the block to match the persisted
 * decision verbatim, so both paths must emit identical markup.
 */
export function renderCentralScenarioBlock(
  central: CentralScenarioDecision,
  opts: { sourceCount?: number; french?: boolean; labels?: CentralScenarioLabels } = {},
): string {
  const sourceCount = opts.sourceCount;
  const labels: CentralScenarioLabels = opts.labels ?? (opts.french
    ? { title: 'Notre scénario central', why: 'Pourquoi nous le retenons', horizon: 'Horizon', implications: 'Conséquences', revision: 'Ce qui nous ferait changer d’avis', confidence: 'Confiance éditoriale' }
    : { title: 'Our central scenario', why: 'Why we select it', horizon: 'Horizon', implications: 'Implications', revision: 'What would change our view', confidence: 'Editorial confidence' });
  const confidenceLabel = opts.french
    ? ({ high: 'élevée', medium: 'modérée', low: 'faible' }[central.confidence] ?? central.confidence)
    : central.confidence;
  return `<section class="nx-block central-scenario">
    <p class="nx-eyebrow" data-no-cite>${esc(labels.title)}</p>
    <h3 class="central-name">${esc(central.name)}</h3>
    <p>${esc(labels.horizon)}: <span class="central-horizon" data-no-cite>${esc(central.horizon)}</span></p>
    <p>${esc(labels.confidence)}: <span class="central-confidence" data-no-cite>${esc(confidenceLabel)}</span></p>
    <div class="central-description">${renderParagraphs(central.description, sourceCount)}</div>
    <h4>${esc(labels.why)}</h4>
    <div class="central-rationale">${renderParagraphs(central.rationale, sourceCount)}</div>
    <h4>${esc(labels.implications)}</h4>
    <ul class="central-implications">${central.implications.map(s => `<li>${replaceCitations(esc(s), sourceCount)}</li>`).join('')}</ul>
    <h4>${esc(labels.revision)}</h4>
    <ul class="central-revision">${central.revisionTriggers.map(s => `<li>${replaceCitations(esc(s), sourceCount)}</li>`).join('')}</ul>
  </section>`;
}

export function renderPositionFirstBriefHTML(input: PositionFirstBriefInput): string {
  const { question, classification, casting, position, analysis, sources, isStrategic } = input;
  const dimensions = dimensionsFromClassification(classification);
  const collision = collisionLabel(dimensions);
  const apaCitations = sources.map((s, i) => formatAPA(s, i + 1));
  // Claude §4: a verified forecastQuestion IS the note's title/chapeau —
  // the reader must see the exact question being answered, not a headline
  // the pipeline invented around it.
  const forecast = input.forecast;
  const title = forecast?.question
    ? String(forecast.question)
    : String(analysis.title ?? position.headline ?? question);
  const detectedReason = classification.detectedSubject ?? classification.reasoning ?? question;

  // ── Style-adaptive labels ──
  // Different think tank styles use different vocabulary for the same sections.
  const style = input.styleProfile ?? 'default';
  const LABELS: Record<string, Record<string, string>> = {
    default: {
      inBrief: 'The Position', problem: 'The Question', lenses: 'The Lenses',
      judgment: 'Our Position', whyBelieve: 'The Evidence', howWeGotHere: 'The Logic',
      howStrong: 'Confidence and Limits', threeFutures: 'Three Futures', roadAhead: 'The Trajectory',
      dismissed: 'What We Ruled Out', watchFor: 'Signals to Watch',
      action: 'The Decision', counterArg: 'The Strongest Objection', changeMind: 'What Would Change Our Position',
    },
    montaigne: {
      inBrief: 'En bref', problem: 'La question', lenses: 'Lentilles analytiques',
      judgment: 'Notre jugement', whyBelieve: 'Pourquoi nous le croyons', howWeGotHere: 'Comment on en est arrivé là',
      howStrong: 'La solidité de notre analyse', threeFutures: 'Trois futurs', roadAhead: 'La route ahead',
      dismissed: 'Ce que nous avons écarté', watchFor: 'Ce qu\'il faut surveiller',
      action: 'Que faire', counterArg: 'Le meilleur contre-argument', changeMind: 'Ce qui changerait notre avis',
    },
    'france-strategie': {
      inBrief: 'En bref', problem: 'La question', lenses: 'Lentilles d\'analyse',
      judgment: 'Notre position', whyBelieve: 'Le fondement de notre analyse', howWeGotHere: 'La chaîne causale',
      howStrong: 'Confiance et limites', threeFutures: 'Scénarios prospectifs', roadAhead: 'Trajectoire',
      dismissed: 'Hypothèses écartées', watchFor: 'Signaux à surveiller',
      action: 'Orientations', counterArg: 'La principale objection', changeMind: 'Ce qui infirmerait notre analyse',
    },
    mckinsey: {
      inBrief: 'In brief', problem: 'The problem', lenses: 'Analytical lenses',
      judgment: 'The core finding', whyBelieve: 'The evidence base', howWeGotHere: 'The causal mechanism',
      howStrong: 'Evidence quality', threeFutures: 'Scenario analysis', roadAhead: 'The outlook',
      dismissed: 'Alternatives considered', watchFor: 'Signals to monitor',
      action: 'Imperatives for leaders', counterArg: 'The strongest counter-argument', changeMind: 'What would change our view',
    },
    rand: {
      inBrief: 'Key findings', problem: 'Research question', lenses: 'Analytical approach',
      judgment: 'Our assessment', whyBelieve: 'Evidence and reasoning', howWeGotHere: 'Causal analysis',
      howStrong: 'Confidence and limitations', threeFutures: 'Plausible futures', roadAhead: 'Projections',
      dismissed: 'Alternative hypotheses', watchFor: 'Indicators to track',
      action: 'Recommendations', counterArg: 'Counter-arguments', changeMind: 'Conditions that would alter our conclusions',
    },
    chatham: {
      inBrief: 'In brief', problem: 'The strategic context', lenses: 'Analytical lenses',
      judgment: 'Our assessment', whyBelieve: 'The evidence', howWeGotHere: 'The mechanism',
      howStrong: 'Confidence and gaps', threeFutures: 'Long-term scenarios', roadAhead: 'The trajectory',
      dismissed: 'Alternatives weighed', watchFor: 'What to watch',
      action: 'Options and trade-offs', counterArg: 'The counter-argument', changeMind: 'What would change our assessment',
    },
    harvard: {
      inBrief: 'Bottom line', problem: 'The problem', lenses: 'Analytical lenses',
      judgment: 'Recommendation', whyBelieve: 'The case', howWeGotHere: 'The logic',
      howStrong: 'Confidence level', threeFutures: 'Scenario analysis', roadAhead: 'Projection',
      dismissed: 'Options rejected', watchFor: 'Decision triggers',
      action: 'Next steps', counterArg: 'The counter-argument', changeMind: 'What would change this recommendation',
    },
    caps: {
      inBrief: 'Synthèse', problem: 'Analyser', lenses: 'Lentilles d\'analyse',
      judgment: 'Notre lecture', whyBelieve: 'Le raisonnement', howWeGotHere: 'La chaîne causale',
      howStrong: 'Confiance et limites', threeFutures: 'Futurs possibles', roadAhead: 'Trajectoire',
      dismissed: 'Hypothèses écartées', watchFor: 'Signaux à surveiller',
      action: 'Agir', counterArg: 'Le contre-argument', changeMind: 'Ce qui infirmerait notre analyse',
    },
  };
  const L = LABELS[style] ?? LABELS.default;

  // ── Format badge + minimal metadata line ──
  const providers = [...new Set(sources.map((s) => s.provider).filter(Boolean))];
  const publicationType = isStrategic ? 'STRATEGIC_REPORT' : 'ARTICLE';
  const fmt = getPublicationFormat(publicationType);
  const formatBadgeHtml = `<span class="format-badge" title="${esc(fmt.description)}">${esc(fmt.label)}</span>`;
  // metaLine mixes raw badge HTML with metadata text — escape the text part
  // only; escaping the whole line renders the badge as literal &lt;span&gt; text.
  // Claude §4: confidence is COMPUTED, not self-declared — family agreement
  // (≥3 forecaster families) and vote dispersion (IQR) decide the label,
  // Stimson-style. The raw position.confidence score no longer ships.
  const computedConfidence = forecast?.question
    ? ((forecast.families ?? 0) >= 3 && (forecast.iqr ?? 1) <= 0.15 ? 'high'
      : (forecast.families ?? 0) >= 2 && (forecast.iqr ?? 1) <= 0.25 ? 'medium' : 'low')
    : null;
  const confidenceDisplay = computedConfidence ?? `${position.confidence}/100`;
  const metaLine = `${formatBadgeHtml} ${esc(`${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })} · ${sources.length} sources · ${providers.length} providers · Confidence: ${confidenceDisplay}`)}`;

  // Forecast dateline (Claude §4): "P = x% by [horizon]" from the forecaster
  // ensemble — never the analyst's uncalibrated guess — plus the
  // information cutoff, OFCE-style.
  const forecastStrip = forecast?.question
    ? `<div class="pf-forecast" data-no-cite>
    ${typeof forecast.probability === 'number' && Number.isFinite(forecast.probability)
      ? `<p class="pf-forecast-p"><strong>P = ${Math.round(forecast.probability * 100)}%</strong>${forecast.horizon ? ` by ${esc(forecast.horizon)}` : ''}</p>`
      : ''}
    ${forecast.cutoff ? `<p class="pf-forecast-cutoff">Information as of ${esc(forecast.cutoff)}</p>` : ''}
  </div>`
    : '';

  // Low-confidence warning banner (if confidence < 65)
  const lowConfidenceWarning = (position.confidence != null && position.confidence < 65)
    ? `<div style="background:#fff3cd;border:1px solid #ffc107;border-radius:8px;padding:12px 16px;margin:16px 0;font-size:0.9em;color:#856404;">
        <strong>⚠️ Low confidence analysis:</strong> This report's confidence score is ${position.confidence}/100. 
        Findings should be treated as preliminary and corroborated with additional sources before use in decision-making.
      </div>`
    : '';

  // ── Action titles (from arbiter, with fallbacks) ──
  // Strip citations from titles — they are narrative acts, not academic claims.
  const titles = position.sectionTitles ?? {};
  const problemTitle = stripCitations(titles.problem || 'The question');
  const evidenceTitle = stripCitations(titles.evidence || 'The assessment');
  const futuresTitle = stripCitations(titles.futures || 'What comes next');
  const actionTitle = stripCitations(titles.action || 'What should be done');

  // ── Key Judgments (NIC/Belfer exec-summary: bottom line + numbered judgments) ──
  const inBrief = position.inBrief ?? [];
  const topVerdict = String(analysis.verdict || position.verdict || '');
  // Lot 3 dateline: probability / horizon / market odds next to the verdict.
  const kf = input.keyFigures;
  const keyFiguresParts: string[] = [];
  if (typeof kf?.probability === 'number' && Number.isFinite(kf.probability)) {
    keyFiguresParts.push(`Probability ${Math.round(kf.probability * 100)}%${kf.scenarioName ? ` — ${esc(kf.scenarioName)}` : ''}`);
  }
  if (kf?.horizon) keyFiguresParts.push(`Horizon ${esc(kf.horizon)}`);
  if (typeof kf?.marketAvgProbability === 'number' && Number.isFinite(kf.marketAvgProbability)) {
    keyFiguresParts.push(`Market odds ${Math.round(kf.marketAvgProbability * 100)}%${kf.marketCount ? ` (${kf.marketCount} market${kf.marketCount > 1 ? 's' : ''})` : ''}`);
    // The divergence IS the editorial value of a forecast next to a market
    // (editorial position 2026-12-06): show it, signed, in points.
    if (typeof kf?.probability === 'number' && Number.isFinite(kf.probability)) {
      const delta = Math.round((kf.probability - kf.marketAvgProbability) * 100);
      if (delta !== 0) keyFiguresParts.push(`NomosX vs market ${delta > 0 ? '+' : '−'}${Math.abs(delta)} pts`);
    }
  }
  const keyFiguresHtml = keyFiguresParts.length > 0
    ? `<p class="key-figures" data-no-cite style="font-size:0.9em;color:var(--muted);margin:0.4em 0 0.8em">${keyFiguresParts.join(' · ')}</p>`
    : '';
  const inBriefHtml = inBrief.length > 0 || keyFiguresParts.length > 0
    ? `<section class="nx-block in-brief key-judgments">
  <p class="nx-eyebrow">${esc(L.inBrief)}</p>
  ${topVerdict ? `<p class="bottom-line">${replaceCitations(esc(topVerdict), sources.length)}</p>` : ''}
  ${keyFiguresHtml}
  ${inBrief.length > 0 ? `<ol class="key-judgments-list">${inBrief.map((b) => `<li>${replaceCitations(esc(b), sources.length)}</li>`).join('')}</ol>` : ''}
</section>`
    : '';

  // ── Structured policy recommendations ──
  const recommendations = position.recommendations ?? (analysis as Record<string, unknown>).recommendations as Record<string, unknown> | undefined;
  const immediateRecs = Array.isArray(recommendations?.immediate) ? (recommendations!.immediate as string[]) : [];
  const shortTermRecs = Array.isArray(recommendations?.shortTerm) ? (recommendations!.shortTerm as string[]) : [];
  const longTermRecs = Array.isArray(recommendations?.longTerm) ? (recommendations!.longTerm as string[]) : [];
  const riskMitigation = Array.isArray(recommendations?.riskMitigation) ? (recommendations!.riskMitigation as string[]) : [];

  const hasRecs = immediateRecs.length > 0 || shortTermRecs.length > 0 || longTermRecs.length > 0 || riskMitigation.length > 0;

  // ── Action Priority Matrix (Harvard M-RCBG exhibit) ──
  // Recommendations as a scannable matrix instead of prose blocks: priority
  // sequence × horizon × move type (central-path vs all-scenario hedge).
  const actionRows: { horizon: string; action: string; moveType: string }[] = [
    ...immediateRecs.map(a => ({ horizon: 'Now · 0–3 mo', action: a, moveType: 'central-path' })),
    ...shortTermRecs.map(a => ({ horizon: '3–12 mo', action: a, moveType: 'central-path' })),
    ...longTermRecs.map(a => ({ horizon: '1–5 yr', action: a, moveType: 'central-path' })),
    ...riskMitigation.map(a => ({ horizon: 'All futures', action: a, moveType: 'robust hedge' })),
  ];
  const actionMatrixHtml = actionRows.length > 0
    ? `<table class="action-matrix"><thead><tr><th data-no-cite>#</th><th data-no-cite>Horizon</th><th data-no-cite>Action</th><th data-no-cite>Type</th></tr></thead><tbody>${actionRows.map((r, i) => `<tr><td data-no-cite class="action-num">${i + 1}</td><td data-no-cite class="action-horizon">${esc(r.horizon)}</td><td>${replaceCitations(esc(r.action), sources.length)}</td><td data-no-cite class="action-type action-type-${r.moveType === 'robust hedge' ? 'hedge' : 'central'}">${esc(r.moveType)}</td></tr>`).join('')}</tbody></table>`
    : '';

  const recommendationsHtml = hasRecs ? `
<section class="nx-block recommendations">
  ${actionMatrixHtml}
</section>` : '';

  // ── Team (compact, integrated into Act I) ──
  const teamHtml = casting.team
    .map(
      (m) => `
    <div class="team-card">
      <div class="team-role">${esc(m.role)} lens</div>
      <div class="team-domain">${esc(m.domain)}</div>
      <div class="team-mandate">${esc(m.mandate)}${m.frictionWith ? ` <span style="opacity:0.5">↔ ${esc(m.frictionWith)}</span>` : ''}</div>
    </div>`
    )
    .join('');

  // ── Scenarios (narrative format — Act III) ──
  // Prefer the persisted decision when supplied: it is what the gate and
  // the note's forecast history certify. Re-resolving here after upstream
  // mutations diverged rendered vs persisted (central_scenario hold).
  const central = input.centralScenario ?? resolveCentralScenario(position);
  const french = ['montaigne', 'france-strategie', 'caps'].includes(style);
  const centralLabels = french
    ? { title: 'Notre scénario central', why: 'Pourquoi nous le retenons', horizon: 'Horizon', implications: 'Conséquences', revision: 'Ce qui nous ferait changer d’avis', confidence: 'Confiance éditoriale', alternatives: 'Alternatives et risques étudiés' }
    : { title: 'Our central scenario', why: 'Why we select it', horizon: 'Horizon', implications: 'Implications', revision: 'What would change our view', confidence: 'Editorial confidence', alternatives: 'Alternatives and risks considered' };
  const centralHtml = central ? renderCentralScenarioBlock(central, { sourceCount: sources.length, french, labels: centralLabels }) : '';
  const scenariosHtml = position.scenarios
    .filter(s => s.name !== central?.name)
    .map(
      (s) => {
        const signalsHtml = s.signals && s.signals.length > 0
          ? `<div class="scenario-signals"><span class="signal-label">Signals to watch:</span> ${s.signals.slice(0, 2).map(sig => `<span class="signal-tag">${esc(sig)}</span>`).join('')}</div>`
          : '';

        // Delphi foresight metrics (sidebar/footer, not mid-text)
        const metaParts: string[] = [];
        if (Array.isArray(s.confidenceInterval)
          && Number.isFinite(s.confidenceInterval[0]) && Number.isFinite(s.confidenceInterval[1])
          && s.confidenceInterval[0] < s.confidenceInterval[1]) {
          metaParts.push(`<span>90% CI: [${Math.round(s.confidenceInterval[0] * 100)}%, ${Math.round(s.confidenceInterval[1] * 100)}%]</span>`);
        }
        if (typeof s.baseRate === 'number') {
          metaParts.push(`<span>Base rate: ${Math.round(s.baseRate * 100)}%</span>`);
        }
        if (typeof s.calibratedProbability === 'number') {
          metaParts.push(`<span>Delphi estimate: ${Math.round(s.calibratedProbability * 100)}%</span>`);
        }
        if (typeof s.sensitivityScore === 'number') {
          const label = s.sensitivityScore < 0.3 ? 'robust' : s.sensitivityScore < 0.6 ? 'moderate' : 'fragile';
          metaParts.push(`<span>Sensitivity: ${label}</span>`);
        }
        const metaHtml = metaParts.length > 0
          ? `<div class="scenario-meta">${metaParts.join('')}</div>`
          : '';

        // Alternative scenario cards are comparison exhibits, not miniature
        // essays: keep the discriminating drivers/tipping point/signals and
        // omit blocker/uncertainty/cross-impact repetitions already carried
        // by the framework and rejected-alternatives analysis.
        const driversHtml = s.keyDrivers && s.keyDrivers.length > 0
          ? `<div class="scenario-drivers"><span class="signal-label">Key drivers:</span> ${s.keyDrivers.slice(0, 2).map(d => `<span class="driver-tag">${esc(d)}</span>`).join('')}</div>`
          : '';

        // PhD-level: narrative set in future tense (preferred over description)
        const narrativeHtml = s.narrative
          ? `<div class="scenario-narrative">${s.signatureMoment ? `<p class="signature-moment" data-no-cite><em>${esc(s.signatureMoment)}</em></p>` : ''}${renderParagraphs(s.narrative, sources.length)}</div>`
          : '';

        // PhD-level: tipping point
        const tippingHtml = s.tippingPoint
          ? `<p class="scenario-tipping"><span class="chain-label">Tipping point:</span> ${renderParagraphs(s.tippingPoint, sources.length)}</p>`
          : '';

        // PhD-level: uncertainty drivers and cross-impact are intentionally
        // not repeated inside every alternative card; the framework carries
        // the uncertainty architecture once.
        return `
    <div class="scenario-row${s.isWildcard ? ' scenario-wildcard' : ''}">
      <div class="scenario-head">
        <span class="scenario-name">${esc(s.name)}${position.dominantScenario === s.name ? ' · central' : ''}${s.isWildcard ? ' · wildcard' : ''}</span>
        <span class="scenario-prob" data-no-cite>${esc(scenarioProbLabel(s))}</span>
      </div>
      ${s.axisPosition ? `<div class="scenario-axis" data-no-cite><span class="signal-label">Matrix position:</span> ${esc(s.axisPosition)}</div>` : ''}
      ${narrativeHtml || `<div class="scenario-desc">${replaceCitations(esc(s.description), sources.length)}</div>`}
      ${metaHtml}
      ${driversHtml}
      ${tippingHtml}
      ${signalsHtml}
    </div>`;
      }
    )
    .join('');

  // ── Prospective Framework (PhD-level foresight architecture) ──
  const pf = position.prospectiveFramework;
  const predeterminedHtml = pf?.predeterminedElements && pf.predeterminedElements.length > 0
    ? `<div class="pf-predetermined"><p class="pf-predetermined-title" data-no-cite>Already written — true in every future</p><ul class="pf-predetermined-list">${pf.predeterminedElements.map(e => `<li>${renderParagraphs(e, sources.length)}</li>`).join('')}</ul></div>`
    : '';
  const axesHtml = pf?.criticalUncertainties && pf.criticalUncertainties.length >= 2
    ? `<div class="pf-axes"><p class="pf-axes-title" data-no-cite>The two uncertainties that decide everything</p>${pf.criticalUncertainties.slice(0, 2).map(u => `<div class="pf-axis"><span class="pf-axis-name">${esc(u.name)}</span><span class="pf-axis-poles">${esc(u.poleA)} <span class="pf-axis-sep">⟷</span> ${esc(u.poleB)}</span></div>`).join('')}</div>`
    : '';

  // ── 2×2 uncertainty matrix (Shell-style signature exhibit) ──
  // X = criticalUncertainties[0] (poleA left / poleB right)
  // Y = criticalUncertainties[1] (poleA top / poleB bottom)
  // Scenarios are placed in a quadrant when their axisPosition text matches
  // a pole keyword on both axes; unplaceable scenarios go to the legend.
  let matrixHtml = '';
  if (pf?.criticalUncertainties && pf.criticalUncertainties.length >= 2 && position.scenarios?.length) {
    const [ux, uy] = pf.criticalUncertainties;
    const lc = (s: string) => String(s || '').toLowerCase();
    const matchPole = (axisPos: string, u: { poleA: string; poleB: string }): 'A' | 'B' | null => {
      const hasA = u.poleA && axisPos.includes(lc(u.poleA));
      const hasB = u.poleB && axisPos.includes(lc(u.poleB));
      if (hasA && !hasB) return 'A';
      if (hasB && !hasA) return 'B';
      return null;
    };
    const quadrants: Record<string, string[]> = { AA: [], AB: [], BA: [], BB: [] };
    const unplaced: string[] = [];
    for (const s of position.scenarios) {
      const axisPos = lc(s.axisPosition || '');
      const x = matchPole(axisPos, ux);
      const y = matchPole(axisPos, uy);
      if (x && y) quadrants[`${x}${y}`].push(s.name);
      else unplaced.push(s.name);
    }
    // Cell labels repeat the axes four times; use the concise pole names
    // (text before the colon, or a short prefix) while the axis definitions
    // above carry the full formulation exactly once.
    const shortPole = (pole: string): string => {
      const beforeColon = pole.split(':')[0]?.trim() ?? '';
      const base = beforeColon.length >= 4 ? beforeColon : pole.trim();
      const words = base.split(/\s+/).filter(Boolean);
      return words.length > 8 ? `${words.slice(0, 8).join(' ')}…` : base;
    };
    const cell = (key: string, xPole: string, yPole: string) =>
      `<div class="pf-matrix-cell"><span class="pf-matrix-cell-label">${esc(shortPole(xPole))} × ${esc(shortPole(yPole))}</span>${quadrants[key].map(n => `<span class="pf-matrix-scenario">${esc(n)}</span>`).join('')}</div>`;
    matrixHtml = `<div class="pf-matrix" data-no-cite>
  <div class="pf-matrix-y-label">${esc(uy.name)}: <span>${esc(uy.poleA)}</span> ↑ / <span>${esc(uy.poleB)}</span> ↓</div>
  <div class="pf-matrix-grid">
    ${cell('AA', ux.poleA, uy.poleA)}${cell('BA', ux.poleB, uy.poleA)}
    ${cell('AB', ux.poleA, uy.poleB)}${cell('BB', ux.poleB, uy.poleB)}
  </div>
  <div class="pf-matrix-x-label">${esc(ux.name)}: <span>${esc(ux.poleA)}</span> ← → <span>${esc(ux.poleB)}</span></div>
  ${unplaced.length ? `<p class="pf-matrix-legend">Scenarios (position indicated in text): ${unplaced.map(esc).join(' · ')}</p>` : ''}
</div>`;
  }
  const prospectiveFrameworkHtml = pf ? `
    <section class="nx-block prospective-framework">
      <p class="nx-eyebrow">The Foresight Framework</p>
      ${pf.horizon ? `<p class="pf-horizon"><span class="chain-label">Horizon:</span> ${renderParagraphs(pf.horizon, sources.length)}</p>` : ''}
      ${predeterminedHtml}
      ${axesHtml}
      ${matrixHtml}
      ${pf.baseRateContext ? `<p class="pf-base-rate"><span class="chain-label">Base rate context:</span> ${renderParagraphs(pf.baseRateContext, sources.length)}</p>` : ''}
      ${pf.fermiDecomposition ? `<p class="pf-fermi"><span class="chain-label">Fermi decomposition:</span> ${renderParagraphs(pf.fermiDecomposition, sources.length)}</p>` : ''}
      ${pf.keyUncertainties && pf.keyUncertainties.length > 0
        ? `<div class="pf-uncertainties"><span class="signal-label">Key uncertainties:</span> ${pf.keyUncertainties.map(u => `<span class="uncertainty-tag">${esc(u)}</span>`).join('')}</div>`
        : ''}
      ${pf.crossImpactSummary ? `<p class="pf-cross-impact"><span class="chain-label">Cross-impact:</span> ${renderParagraphs(pf.crossImpactSummary, sources.length)}</p>` : ''}
      ${pf.snowLeopards && pf.snowLeopards.length > 0
        ? `<div class="pf-snow-leopards"><span class="signal-label">Snow leopards (underappreciated phenomena):</span> ${pf.snowLeopards.map(sl => `<span class="snow-leopard-tag">${esc(sl)}</span>`).join('')}</div>`
        : ''}
      ${pf.methodologyNote ? `<p class="pf-methodology" style="font-size:0.85em;color:var(--muted);font-style:italic;margin-top:0.75rem;">${renderParagraphs(pf.methodologyNote, sources.length)}</p>` : ''}
    </section>` : '';

  // ── Causal chain ──
  const causalChain = (analysis.causalChain as any[]) || [];
  const chainHtml = causalChain.length > 0
    ? causalChain.map((link, idx) => {
        const claim = String(link.claim || '');
        const evidence = String(link.evidence || '');
        const warrant = String(link.warrant || '');
        const status = String(link.temporalStatus || '');
        const statusLabel = status === 'present_fact' ? 'Present Fact' : status === 'active_mechanism' ? 'Active Mechanism' : status === 'future_extrapolation' ? 'Future Projection' : '';
        const parts: string[] = [];
        if (claim) parts.push(`<p class="chain-claim">${renderParagraphs(claim, sources.length)}</p>`);
        if (evidence && evidence !== claim) parts.push(`<p class="chain-evidence"><span class="chain-label">Evidence:</span> ${renderParagraphs(evidence, sources.length)}</p>`);
        if (warrant) parts.push(`<p class="chain-warrant"><span class="chain-label">Mechanism:</span> ${renderParagraphs(warrant, sources.length)}</p>`);
        return `<div class="chain-link${idx < causalChain.length - 1 ? ' chain-connected' : ''}">
          ${statusLabel ? `<span class="chain-status chain-status-${status}">${statusLabel}</span>` : ''}
          ${parts.join('')}
        </div>`;
      }).join('\n')
    : '';

  // ── Trajectory as prose — assumptions get their own labelled block
  // (Claude §4, PIIE-style "key assumptions": if X, then…) instead of
  // being buried inside the trajectory paragraph. ──
  const trajectory = analysis.trajectory as any;
  const trajectoryAssumptions = trajectory?.assumptions ? String(trajectory.assumptions) : '';
  const trajectoryHtml = trajectory
    ? renderParagraphs(String(trajectory.state), sources.length)
    : '';

  // ── Rejected alternatives ──
  const rejectedAlts = (analysis.rejectedAlternatives as any[]) || [];
  const rejectedHtml = rejectedAlts.length > 0
    ? rejectedAlts.map((ra) => {
        const scenario = String(ra.scenario || '');
        const why = String(ra.whyRejected || '');
        const risk = String(ra.residualRisk || '');
        return `<div class="rejected-alt">
          ${scenario ? `<p class="rejected-scenario">${renderParagraphs(scenario, sources.length)}</p>` : ''}
          ${why ? `<p class="rejected-why"><span class="chain-label">Why rejected:</span> ${renderParagraphs(why, sources.length)}</p>` : ''}
          ${risk ? `<p class="rejected-risk"><span class="chain-label">Residual risk:</span> ${renderParagraphs(risk, sources.length)}</p>` : ''}
        </div>`;
      }).join('\n')
    : '';

  // ── What to watch ──
  const whatToWatch = analysis.whatToWatch as any;
  const watchSignalsHtml = whatToWatch && Array.isArray(whatToWatch.signals) && whatToWatch.signals.length > 0
    ? `<div class="scenario-signals" style="margin-top:0.5rem">${whatToWatch.signals.map((s: string) => `<span class="signal-tag">${replaceCitations(esc(s), sources.length)}</span>`).join('')}</div>`
    : '';
  const revisionTriggers = central?.revisionTriggers.length ? central.revisionTriggers.join(' ') : whatToWatch?.whatWouldChangeMind;
  const watchChangeMindHtml = revisionTriggers
    ? `<p class="change-mind" style="margin-top:0.75rem"><span class="chain-label">What would change our mind:</span> ${replaceCitations(esc(String(revisionTriggers)), sources.length)}</p>`
    : '';
  // Conditional signals: "if X is observed, p moves to Y" — the decision-
  // ready form of a watch list (FRI conditional trees; RAND × Metaculus).
  const conditional = Array.isArray(whatToWatch?.conditional)
    ? (whatToWatch.conditional as Array<{ signal?: unknown; pIfObserved?: unknown }>)
        .map(c => ({ signal: String(c?.signal ?? '').trim(), p: Number(c?.pIfObserved) }))
        .filter(c => c.signal.length > 8 && Number.isFinite(c.p) && c.p >= 0 && c.p <= 1)
        .slice(0, 5)
    : [];
  const watchConditionalHtml = conditional.length
    ? `<ul class="conditional-signals">${conditional.map(c => `<li class="conditional-signal">${french ? 'Si' : 'If'} ${replaceCitations(esc(c.signal), sources.length)} → <strong data-no-cite>${Math.round(c.p * 100)}%</strong></li>`).join('')}</ul>`
    : '';
  const watchHorizonHtml = whatToWatch?.horizonCheck
    ? `<p class="horizon" style="margin-top:0.5rem"><span class="chain-label">Revisit by:</span> ${replaceCitations(esc(String(whatToWatch.horizonCheck)), sources.length)}</p>`
    : '';

  // ── Evidence assessment ──
  const evidenceAssessment = analysis.evidenceAssessment as any;
  const evidenceAssessmentHtml = evidenceAssessment
    ? `${Array.isArray(evidenceAssessment.strongestLinks) && evidenceAssessment.strongestLinks.length > 0
        ? `<div style="margin-bottom:0.75rem"><p style="font-weight:600;margin-bottom:4px;">Strongest links</p>${renderAsProse(evidenceAssessment.strongestLinks, sources.length)}</div>`
        : ''}${evidenceAssessment.weakestLink ? `<p class="weakest-link" style="margin-bottom:0.75rem"><span class="chain-label">Weakest link:</span> ${renderParagraphs(String(evidenceAssessment.weakestLink), sources.length)}</p>` : ''}${Array.isArray(evidenceAssessment.gaps) && evidenceAssessment.gaps.length > 0
        ? `<div style="margin-bottom:0.75rem"><p style="font-weight:600;margin-bottom:4px;">Evidence gaps</p>${renderAsProse(evidenceAssessment.gaps)}</div>`
        : ''}${evidenceAssessment.sourceDiversity ? `<p class="source-diversity"><span class="chain-label">Source diversity:</span> ${renderParagraphs(String(evidenceAssessment.sourceDiversity), sources.length)}</p>` : ''}`
    : '';

  // ── Key findings (integrated into In Brief, not separate section) ──

  // ── Verdict and through line ──
  const verdictText = String(analysis.verdict || position.verdict || '');
  const throughLine = String(analysis.throughLine || '');
  const anchoringBasis = String(analysis.anchoringBasis || '');
  const rawBaseRate = (analysis as any).baseRate;
  const structuredBaseRate = rawBaseRate && typeof rawBaseRate === 'object'
    && String(rawBaseRate.referenceClass ?? '').trim().length > 4
    && String(rawBaseRate.frequency ?? '').trim().length > 1
    && String(rawBaseRate.period ?? '').trim().length > 1
    && String(rawBaseRate.source ?? '').trim().length > 0
    ? {
      referenceClass: String(rawBaseRate.referenceClass).trim(),
      frequency: String(rawBaseRate.frequency).trim(),
      period: String(rawBaseRate.period).trim(),
      source: String(rawBaseRate.source).trim(),
    }
    : null;

  // ════════════════════════════════════════════════════════════════════════
  // BUILD 4-ACT NARRATIVE STRUCTURE
  // ════════════════════════════════════════════════════════════════════════

  // ── ACT I: THE QUESTION (Map) ──
  // data-no-cite marks "protected zones" — citation-repair will NEVER inject
  // citations into these elements. They are narrative/editorial voice, not
  // academic claims. This is structural protection, not regex post-processing.
  const actI = `
<section class="nx-act" data-act="1">
  <p class="act-method-label" data-no-cite>Map</p>
  <h2 class="act-title" data-no-cite>${esc(problemTitle)}</h2>
</section>`;

  // ── ACT II: THE EVIDENCE (Confront) ──
  const actIIParts: string[] = [];
  actIIParts.push(`<h2 class="act-title" data-no-cite>${esc(evidenceTitle)}</h2>`);
  if (verdictText) {
    actIIParts.push(`<section class="nx-block verdict"><p class="nx-eyebrow" data-no-cite>${esc(L.judgment)}</p><div class="verdict-block">${renderParagraphs(verdictText, sources.length)}</div></section>`);
  }
  if (throughLine) {
    // Through-line is the editorial voice of NomosX — never contains citations
    actIIParts.push(`<p class="through-line" data-no-cite style="font-size:1.1em;font-weight:500;color:var(--muted);margin:1.5em 0">${esc(stripCitations(throughLine))}</p>`);
  }
  if (anchoringBasis || structuredBaseRate) {
    const baseRateHtml = structuredBaseRate
      ? `<p class="structured-base-rate" data-base-rate="structured"><strong data-no-cite>${french ? 'Taux de base' : 'Base rate'}:</strong> ${esc(structuredBaseRate.frequency)} ${french ? 'pour' : 'for'} <em>${esc(structuredBaseRate.referenceClass)}</em> (${esc(structuredBaseRate.period)}) ${replaceCitations(esc(structuredBaseRate.source), sources.length)}</p>`
      : '';
    actIIParts.push(`<section class="nx-block anchoring"><p class="nx-eyebrow" data-no-cite>${esc(L.whyBelieve)}</p><div class="verdict-block">${baseRateHtml}${renderParagraphs(anchoringBasis, sources.length)}</div></section>`);
  }
  // Actor map (required element): who can move the outcome, with incentive,
  // lever, stance on the central scenario and commitment strength. A
  // compact table — the judge and the reader both look for it by name.
  const actorMapHtml = renderActorMap(analysis.actorMap, sources.length, french);
  if (actorMapHtml) actIIParts.push(actorMapHtml);
  if (chainHtml) {
    actIIParts.push(`<section class="nx-block causal-chain"><p class="nx-eyebrow" data-no-cite>${esc(L.howWeGotHere)}</p>${chainHtml}</section>`);
  }
  if (evidenceAssessmentHtml) {
    actIIParts.push(`<section class="nx-block evidence-assessment"><p class="nx-eyebrow" data-no-cite>${esc(L.howStrong)}</p>${evidenceAssessmentHtml}</section>`);
  }
  const actII = `<section class="nx-act" data-act="2"><p class="act-method-label" data-no-cite>Confront</p>${actIIParts.join('\n')}</section>`;

  // Nomos Arc transition: Act II → Act III
  const transitionIItoIII = `<p class="nx-act-transition" data-no-cite style="text-align:center;font-style:italic;color:var(--muted);margin:1.5em 0;font-size:0.95em;">The evidence points to one conclusion. But the future has not yet been written.</p>`;

  // ── ACT III: THE FUTURES (Quantify) — Prospective PhD space ──
  const actIIIParts: string[] = [];
  actIIIParts.push(`<h2 class="act-title" data-no-cite>${esc(futuresTitle)}</h2>`);

  // 1. Foresight Framework (the architecture behind the scenarios)
  if (prospectiveFrameworkHtml) {
    actIIIParts.push(prospectiveFrameworkHtml);
  }

  // 2. The Scenarios (narrative format)
  actIIIParts.unshift(centralHtml);

  // 2b. Scenario comparison table — the exhibit an analyst scans first
  // (probability, CI, sensitivity, drivers). All cells carry data-no-cite:
  // probabilities/CIs are model estimates and scenario names may contain
  // numbers — the Invariant-6 sanitizer must not touch them.
  if (Array.isArray(position.scenarios) && position.scenarios.length > 1) {
    const parseProb = (p: unknown): number | null => {
      const m = String(p ?? '').match(/(\d+(?:\.\d+)?)/);
      return m ? parseFloat(m[1]) : null;
    };
    const sortProb = (s: (typeof position.scenarios)[number]): number =>
      typeof s.empiricalProbability === 'number' && Number.isFinite(s.empiricalProbability)
        ? s.empiricalProbability
        : (parseProb(s.probability) ?? 0) / 100;
    const tableRows = [...position.scenarios]
      .sort((a, b) => sortProb(b) - sortProb(a))
      .map((s) => {
        const probCell = scenarioProbLabel(s);
        const ci = Array.isArray(s.confidenceInterval)
          && Number.isFinite(s.confidenceInterval[0]) && Number.isFinite(s.confidenceInterval[1])
          && s.confidenceInterval[0] < s.confidenceInterval[1]
          ? `${Math.round(s.confidenceInterval[0] * 100)}–${Math.round(s.confidenceInterval[1] * 100)}%`
          : '—';
        const sens = typeof s.sensitivityScore === 'number'
          ? (s.sensitivityScore < 0.3 ? 'robust' : s.sensitivityScore < 0.6 ? 'moderate' : 'fragile')
          : '—';
        const isCentralRow = s.name === central?.name || position.dominantScenario === s.name;
        return `<tr${isCentralRow ? ' class="scenario-central-row"' : ''}><td data-no-cite>${esc(s.name)}${isCentralRow ? ' · central' : ''}${s.isWildcard ? ' · wildcard' : ''}</td><td data-no-cite>${esc(probCell)}</td><td data-no-cite>${ci}</td><td data-no-cite>${sens}</td><td data-no-cite>${(s.keyDrivers || []).slice(0, 2).map((d: string) => esc(d)).join('; ') || '—'}</td></tr>`;
      })
      .join('');
    actIIIParts.push(`<section class="nx-block scenario-table-wrap"><table class="scenario-table"><thead><tr><th data-no-cite>Scenario</th><th data-no-cite>Prob.</th><th data-no-cite>90% CI</th><th data-no-cite>Sensitivity</th><th data-no-cite>Key drivers</th></tr></thead><tbody>${tableRows}</tbody></table></section>`);
  }

  if (scenariosHtml) actIIIParts.push(`<section class="nx-block scenarios-block"><details><summary data-no-cite>${esc(centralLabels.alternatives)}</summary>${scenariosHtml}</details></section>`);

  // 3. The Trajectory (where things are heading)
  if (trajectoryHtml) {
    actIIIParts.push(`<section class="nx-block trajectory"><p class="nx-eyebrow" data-no-cite>${esc(L.roadAhead)}</p>${trajectoryHtml}</section>`);
  }
  if (trajectoryAssumptions) {
    actIIIParts.push(`<section class="nx-block key-assumptions"><p class="nx-eyebrow" data-no-cite>${esc(L.keyAssumptions ?? 'Key assumptions')}</p><p class="assumptions-intro" data-no-cite>If these hold, then our central scenario follows — if one breaks, revisit the probability above.</p>${renderParagraphs(trajectoryAssumptions, sources.length)}</section>`);
  }

  // 4. What We Ruled Out (rejected alternatives)
  if (rejectedHtml) {
    // Claude §4 (Eurasia Group-style): name the recurring media narratives
    // judged improbable — the rejected alternatives ARE the false leads.
    actIIIParts.push(`<section class="nx-block rejected-alternatives"><p class="nx-eyebrow" data-no-cite>${esc(L.dismissed)}</p><p class="false-leads-intro" data-no-cite>Recurring narratives we judged improbable — the probability above does not price them in.</p>${rejectedHtml}</section>`);
  }

  // 5. Signals to Watch (early warning indicators)
  // Decision-grade monitor: each early-warning signal wired to the scenario it
  // favors — the step where scenario planning usually breaks down is unwired
  // signals, so we render the mapping explicitly.
  const signalRows = (position.scenarios || [])
    .filter(s => !s.isWildcard && Array.isArray(s.signals) && s.signals.length > 0)
    .flatMap(s => s.signals!.slice(0, 3).map(sig => ({ signal: sig, favors: s.name })))
    .slice(0, 8);
  const signalMonitorHtml = signalRows.length > 0
    ? `<table class="signal-monitor-table"><thead><tr><th data-no-cite>If you observe</th><th data-no-cite>It favors</th></tr></thead><tbody>${signalRows.map(r => `<tr><td>${replaceCitations(esc(r.signal), sources.length)}</td><td data-no-cite class="signal-favors">${esc(r.favors)}</td></tr>`).join('')}</tbody></table>`
    : '';
  if (watchSignalsHtml || watchChangeMindHtml || watchHorizonHtml || signalMonitorHtml) {
    actIIIParts.push(`<section class="nx-block what-to-watch"><p class="nx-eyebrow" data-no-cite>${esc(L.watchFor)}</p>${signalMonitorHtml}${watchSignalsHtml}${watchConditionalHtml}${watchChangeMindHtml}${watchHorizonHtml}</section>`);
  }
  const actIII = `<section class="nx-act" data-act="3" data-prospective="true"><p class="act-method-label" data-no-cite>Quantify</p>${actIIIParts.join('\n')}</section>`;

  // Nomos Arc transition: Act III → Act IV
  const transitionIIItoIV = `<p class="nx-act-transition" data-no-cite style="text-align:center;font-style:italic;color:var(--muted);margin:1.5em 0;font-size:0.95em;">${french ? 'Un scénario central, une décision à prendre.' : 'One central outlook, a decision to make.'}</p>`;

  // ── ACT IV: THE DECISION (Decide) ──
  const actIVParts: string[] = [];
  actIVParts.push(`<h2 class="act-title" data-no-cite>${esc(actionTitle)}</h2>`);
  if (recommendationsHtml) actIVParts.push(recommendationsHtml);
  // Decision logic (Shell discipline): hedge rows hold under EVERY scenario;
  // the sequenced moves assume the central outlook — readers must know which
  // is which, or scenarios stay decorative.
  if (hasRecs && riskMitigation.length > 0) {
    actIVParts.push(`<p class="decision-logic" data-no-cite>Hedging actions hold under every scenario in this analysis; the sequenced moves above assume the central outlook and should be revisited if the early-warning signals favor an alternative.</p>`);
  }
  if (position.objections.length > 0) actIVParts.push(`<section class="nx-block objections"><p class="nx-eyebrow" data-no-cite>${esc(L.counterArg)}</p>${renderAsProse(position.objections, sources.length)}</section>`);
  if (position.whatChangesMind.length > 0) actIVParts.push(`<section class="nx-block trace"><p class="nx-eyebrow" data-no-cite>${esc(L.changeMind)}</p>${renderAsProse(position.whatChangesMind, sources.length)}</section>`);
  const actIV = `<section class="nx-act" data-act="4"><p class="act-method-label" data-no-cite>Decide</p>${actIVParts.join('\n')}</section>`;

  const rawHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  ${CSS}
</head>
<body>
  <article class="nomosx-brief">
    <h1 data-no-cite>${esc(title)}</h1>
    <div class="brief-meta" data-no-cite>${metaLine}</div>
    ${forecastStrip}

    ${position.lede ? `<p class="nx-lede" data-no-cite>${esc(position.lede)}</p>` : ''}

    ${lowConfidenceWarning}

    ${inBriefHtml}

    ${actI}
    ${actII}
    ${transitionIItoIII}
    ${actIII}
    ${transitionIIItoIV}
    ${actIV}

    <section class="references-section">
      <h2>Sources</h2>
      ${apaCitations.map((c) => renderAPAHtml(c)).join('\n')}
    </section>

    <section class="nx-block colophon" data-no-cite>
      <p class="nx-eyebrow">How this analysis was produced</p>
      <p class="colophon-text">This report was generated by the NomosX research pipeline from ${sources.length} sources across ${providers.length} providers. Scenario probabilities are model estimates, not calibrated forecasts. Evidence coverage is reported in the methodological note. Claims marked "not established" indicate evidence we could not source — we do not fill gaps.</p>
      <details class="production-metadata">
        <summary>${esc(L.problem)} · ${esc(L.lenses)}</summary>
        <p class="detected-subject">${esc(detectedReason)}</p>
        <div class="dedicated-team">${teamHtml}</div>
      </details>
    </section>

    <footer class="nx-brief-footer" style="margin-top:3rem;padding-top:1.5rem;border-top:1px solid var(--border);text-align:center;font-size:0.85em;color:var(--muted);">
      NomosX — From Chaos to Nomos.
    </footer>
  </article>
</body>
</html>`;

  // ── POST-RENDER SAFETY NET ──
  // The primary protection is the data-no-cite attribute, which citation-repair
  // respects during injection (see citation-repair.ts). This post-render pass
  // is a SAFETY NET ONLY — it catches any citations that slipped through via
  // edge cases (e.g., LLM-generated [SRC-N] in titles that the renderer's esc()
  // preserved, or citations injected by other pipeline stages).
  //
  // Strategy: strip ALL <sup> and [SRC-N] from ANY element with data-no-cite.
  // This is tag-agnostic — works for h1, h2, p, div, span, etc.
  return rawHtml.replace(
    /<(\w+)\b([^>]*\bdata-no-cite\b[^>]*)>([\s\S]*?)<\/\1>/gi,
    (m, tag, attrs, inner) => {
      const cleaned = inner
        .replace(/<sup\b[^>]*>[\s\S]*?<\/sup>/gi, '')
        .replace(/\[SRC-\d+(?:\s*,\s*SRC-\d+)*\]/gi, '')
        .replace(/\s+([.,;:!?])/g, '$1')
        .replace(/\s{2,}/g, ' ')
        .trim();
      return `<${tag}${attrs}>${cleaned}</${tag}>`;
    }
  );
}
