/**
 * Editorial contract on the RENDERED note (2026-12-06).
 *
 * checkRequiredElements (gap-fill) reads the analyst JSON; the binary judge
 * reads the rendered HTML. They disagreed (radar run 2026-12-02: JSON check
 * "actor map present" on a keyword, judge "absent" because no actor section
 * was rendered). This check reads what the reader and the judge read, by the
 * renderer's section classes, so the verdict is deterministic and the judge
 * receives it as a fact instead of hunting for it in 40k characters.
 */

export interface RenderedContractResult {
  present: string[];
  missing: string[];
  total: number;
}

const strip = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function section(html: string, cls: string): string {
  const re = new RegExp(`<section\\b[^>]*class=(["'])[^"']*\\b${cls}\\b[^"']*\\1[^>]*>[\\s\\S]*?<\\/section\\s*>`, 'i');
  return html.match(re)?.[0] ?? '';
}

const UNIT_FIGURE = /\d[\d.,]*\s?(%|per ?cent|bn\b|billion|million|milliards?|trillion|USD|EUR|€|\$|GW|MW|TWh|Mt\b|bps|points?)/gi;

export const CONTRACT_ELEMENTS: Array<{ id: string; label: string; test: (html: string) => boolean }> = [
  {
    id: 'bottom_line',
    label: 'bottom line up front',
    test: h => strip(section(h, 'in-brief')).length > 60 || /class="bottom-line"[^>]*>[^<]{40,}/i.test(h),
  },
  {
    id: 'base_rate',
    label: 'base rate with a reference class',
    // A base rate is a frequency: the label alone is not one. Pilot note
    // 2026-09-29 rendered "Base rate context: No defensible numerical base
    // rate is available" — present by keyword, absent in substance.
    test: h => {
      const text = strip(h.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' '));
      const spans = text.match(/(?:base rate|taux de base|reference class|classe de référence)[^.]{0,220}/gi) ?? [];
      // …and a frequency over a named class ("3 of 11", "since 2000",
      // "comparable cases"): a bare "Base rate: 25%" on a scenario card is a
      // prior, not a reference class.
      const REF_CLASS = /\b\d+\s+(?:of|out of|sur)\s+\d+|\b(?:since|depuis)\s+\d{4}|comparable|analog|episodes?|épisodes?|\bcases\b|\bcas\b|histori/i;
      return spans.some(sp => /\d/.test(sp) && REF_CLASS.test(sp) && !/\b(no|not|aucun|pas de|unavailable|non disponible|cannot)\b/i.test(sp));
    },
  },
  {
    id: 'quantitative_core',
    label: 'quantitative core',
    test: h => /nx-computed-exhibit|nx-quant-section|computed-exhibit/i.test(h)
      || (strip(section(h, 'anchoring') + section(h, 'causal-chain') + section(h, 'evidence-assessment')).match(UNIT_FIGURE) ?? []).length >= 3,
  },
  {
    id: 'actor_map',
    label: 'actor map',
    test: h => (section(h, 'actor-map').match(/<tr>/gi) ?? []).length >= 3, // header + ≥2 actors
  },
  {
    id: 'tipping_points',
    label: 'tipping points',
    test: h => /scenario-tipping|tipping point|point de bascule/i.test(h) || strip(section(h, 'rejected-alternatives')).length > 120,
  },
  {
    id: 'watch_indicators',
    label: 'watch indicators',
    test: h => {
      const w = section(h, 'what-to-watch');
      return (w.match(/signal-tag|<li\b/gi) ?? []).length >= 2;
    },
  },
  {
    id: 'decision_consequences',
    label: 'decision consequences',
    test: h => strip(section(h, 'recommendations')).length > 80,
  },
];

export function checkRenderedContract(html: string): RenderedContractResult {
  const present: string[] = [];
  const missing: string[] = [];
  for (const el of CONTRACT_ELEMENTS) (el.test(html) ? present : missing).push(el.id);
  return { present, missing, total: CONTRACT_ELEMENTS.length };
}
