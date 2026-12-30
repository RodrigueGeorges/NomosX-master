/**
 * Audited notes shipped with the code. They show in the same pages as the
 * publications of the database, and stay readable when the database is down.
 */
import type { FeaturedVerdictData } from '@/components/signature/FeaturedVerdictCard';
import type { BriefLike } from '@/lib/inquiry-mapper';
import { getPublicationFormat } from '@/lib/publication-formats';
import type { InquiryData } from '@/lib/queries/public-inquiry';
import { html as riyadh } from './riyadh-security-without-israel';

interface EditorialNote {
  slug: string;
  title: string;
  summary: string;
  html: string;
  publishedAt: string;
  topics: string[];
  domain: string;
  verticalSlug: string;
  sources: number;
  readTime: number;
  featured: Pick<FeaturedVerdictData, 'verdictPrefix' | 'verdictBody' | 'confidence' | 'scenarios' | 'objections' | 'updatedAt' | 'serialId'>;
}

export const EDITORIAL_NOTES: EditorialNote[] = [
  {
    slug: 'riyadh-security-without-israel',
    title: 'Riyadh Is Building Its Security Without Israel',
    summary: 'Saudi Arabia will not formally join the Abraham Accords by 31 December 2027 (just over 80% likely). War came to the Gulf, and Riyadh turned to Pakistan and Turkey.',
    html: riyadh,
    publishedAt: '2026-12-30T12:00:00.000Z',
    topics: ['Geopolitics', 'Security'],
    domain: 'Geopolitics',
    verticalSlug: 'geopolitics',
    sources: 13,
    readTime: 8,
    featured: {
      verdictPrefix: 'Position',
      verdictBody: 'Saudi Arabia will not formally join the Abraham Accords by 31 December 2027 (just over 80% likely).',
      confidence: '80%',
      scenarios: 3,
      objections: 4,
      updatedAt: 'DEC 30, 2026',
      serialId: 'NX-2026-1230-RIYA',
    },
  },
];

const LABEL = 'Editorial Note';
const newestFirst = <T extends { publishedAt: string }>(items: T[]): T[] => [...items].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

export function editorialInquiry(slug: string): InquiryData | null {
  const n = EDITORIAL_NOTES.find(x => x.slug === slug);
  if (!n) return null;
  return {
    id: n.slug, publicId: n.slug, title: n.title, content: n.html, type: 'DECISION_MEMO',
    format: { ...getPublicationFormat('DECISION_MEMO'), label: LABEL, pages: '', sourceDepth: '', description: '' } as unknown as InquiryData['format'],
    publishedAt: n.publishedAt, readTime: n.readTime, sources: n.sources, topics: n.topics, domain: n.domain, verticalSlug: n.verticalSlug,
    heroImageUrl: null, trustScore: null, desk: null, forecastRevisions: [], initialQuestion: null, shippedWithCode: true,
  };
}

export const editorialBriefs = (): BriefLike[] => EDITORIAL_NOTES.map(n => ({
  id: n.slug, title: n.title, summary: n.summary, type: 'DECISION_MEMO', publishedAt: n.publishedAt, readTime: n.readTime,
  sources: n.sources, topics: n.topics, trustScore: null, displayType: LABEL, hasForesight: false, heroImageUrl: null,
}));

/** Notes of the code and of the database in one list, latest first. */
export const withEditorialNotes = <T extends BriefLike>(briefs: T[], limit: number): BriefLike[] =>
  newestFirst([...editorialBriefs(), ...briefs]).slice(0, limit);

export function editorialVerdict(id: string | undefined): FeaturedVerdictData | null {
  const n = EDITORIAL_NOTES.find(x => x.slug === id);
  return n ? { question: n.title, ...n.featured, sources: n.sources, domains: [n.verticalSlug], href: `/inquiry/${n.slug}`, withoutCouncil: true } : null;
}
