/**
 * P0 source-integrity: under-review publications must vanish from every
 * public listing surface while their direct page stays reachable.
 */
import {
  publicPublicationWhere,
  excludeUnderReviewClause,
  isUnderReview,
  UNDER_REVIEW_PUBLICATION_IDS,
} from "@/lib/publication-visibility";

const SOME_UNDER_REVIEW_ID = [...UNDER_REVIEW_PUBLICATION_IDS][0];

function flattenAnd(where: any): any[] {
  return Array.isArray(where?.AND) ? where.AND : [];
}

function notInIds(where: any): string[] {
  const out: string[] = [];
  for (const clause of flattenAnd(where)) {
    if (clause?.id?.notIn) out.push(...clause.id.notIn);
  }
  return out;
}

/** Minimal prisma-where semantics for the fields these queries use. */
function matchesWhere(pub: any, where: any): boolean {
  if (where.status && pub.status !== where.status) return false;
  for (const clause of flattenAnd(where)) {
    if (clause.id?.notIn && clause.id.notIn.includes(pub.id)) return false;
    if (clause.publishedAt?.not === null && pub.publishedAt == null) return false;
  }
  if (where.AND && !Array.isArray(where.AND)) return false;
  return true;
}

const publishedUnderReview = {
  id: SOME_UNDER_REVIEW_ID,
  status: "PUBLISHED",
  publishedAt: new Date("2026-09-01"),
};
const publishedNormal = {
  id: "cmzz-normal-note",
  status: "PUBLISHED",
  publishedAt: new Date("2026-09-01"),
};

describe("under-review visibility", () => {
  it("excludes under-review ids BY DEFAULT (every listing inherits)", () => {
    const where = publicPublicationWhere();
    for (const id of UNDER_REVIEW_PUBLICATION_IDS) {
      expect(notInIds(where)).toContain(id);
    }
  });

  it("exclusion composes with caller-supplied extra clauses", () => {
    const where = publicPublicationWhere({ type: "UPDATE_NOTE" });
    expect(where.type).toBe("UPDATE_NOTE");
    expect(notInIds(where)).toContain(SOME_UNDER_REVIEW_ID);
  });

  it("includeUnderReview opt-out removes ONLY the under-review clause", () => {
    const where = publicPublicationWhere({}, { includeUnderReview: true });
    expect(notInIds(where)).not.toContain(SOME_UNDER_REVIEW_ID);
    // demo exclusions still apply
    expect(flattenAnd(where).length).toBeGreaterThan(0);
  });

  it("listing-shaped queries filter the note, normal notes survive", () => {
    // same shape as sitemap / feed / newsletter / briefs queries
    const where = publicPublicationWhere();
    expect(matchesWhere(publishedUnderReview, where)).toBe(false);
    expect(matchesWhere(publishedNormal, where)).toBe(true);
  });

  it("tweet-cron-shaped raw query (AND clause) filters the note", () => {
    const where = {
      status: "PUBLISHED",
      publicId: { not: null },
      tweetedAt: null,
      AND: [excludeUnderReviewClause()],
    };
    expect(matchesWhere(publishedUnderReview, where)).toBe(false);
    expect(matchesWhere(publishedNormal, where)).toBe(true);
  });

  it("direct-page-shaped query keeps the note reachable", () => {
    const where = publicPublicationWhere(
      { OR: [{ id: SOME_UNDER_REVIEW_ID }, { publicId: "x" }] },
      { includeUnderReview: true },
    );
    expect(matchesWhere(publishedUnderReview, where)).toBe(true);
  });

  it("isUnderReview matches exactly the seeded ids", () => {
    expect(isUnderReview(SOME_UNDER_REVIEW_ID)).toBe(true);
    expect(isUnderReview("cmzz-normal-note")).toBe(false);
    expect(isUnderReview(null)).toBe(false);
    expect(UNDER_REVIEW_PUBLICATION_IDS.size).toBe(21);
  });
});

describe("direct page chrome wiring (static regression guard)", () => {
  const fs = require("fs");
  const path = require("path");
  const pageSrc = fs.readFileSync(
    path.join(__dirname, "../../app/[locale]/inquiry/[slug]/page.tsx"),
    "utf-8",
  );

  it("renders the re-examination banner in page chrome, not note html", () => {
    expect(pageSrc).toContain("réexamen éditorial portant sur l’intégrité de ses sources");
    expect(pageSrc).toContain("under editorial re-examination");
    expect(pageSrc).toContain("role=\"alert\"");
  });

  it("noindexes under-review notes", () => {
    expect(pageSrc).toContain("robots: { index: false, follow: false }");
    expect(pageSrc).toContain("isUnderReview(inquiry.id)");
  });
});
