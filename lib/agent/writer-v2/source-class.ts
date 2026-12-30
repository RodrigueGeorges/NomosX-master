/**
 * What kind of source is this? Decided from the host, never from the topic.
 * 'press' is the honest default: an unknown site is not promoted.
 */
export type SourceClass = 'official document' | 'research institute' | 'press';

const OFFICIAL = [/(^|\.)gov(\.[a-z]{2})?$/, /(^|\.)gouv\.[a-z]{2}$/, /(^|\.)gob\.[a-z]{2}$/, /(^|\.)go\.[a-z]{2}$/, /\.mil$/, /\.int$/, /(^|\.)un\.org$/, /(^|\.)unmissions\.org$/, /(^|\.)europa\.eu$/, /(^|\.)(worldbank|imf|oecd|iaea|icj-cij|wto|opec)\.org$/];
const RESEARCH = [/(^|\.)edu(\.[a-z]{2})?$/, /(^|\.)ac\.[a-z]{2}$/, /(^|\.)(rand|csis|brookings|chathamhouse|cfr|sipri|crisisgroup|carnegieendowment|iiss|ifri|bruegel|ecfr|atlanticcouncil|pewresearch|nber|arxiv|doi)\.(org|eu)$/];

export function classifySource(url: string | undefined): SourceClass {
  let host = '';
  try { host = new URL(url ?? '').hostname.toLowerCase().replace(/^www\./, ''); } catch { return 'press'; }
  if (OFFICIAL.some(r => r.test(host))) return 'official document';
  if (RESEARCH.some(r => r.test(host))) return 'research institute';
  return 'press';
}

export const isPrimary = (type: string | undefined): boolean =>
  /official|government|treaty|institut|think.?tank|survey|research|academic|peer|open access|dataset|statistic/i.test(type ?? '');
