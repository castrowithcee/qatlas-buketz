/** When a page is to be checked again. Without database access, so client components can use it too. */

/** The periods that begin anew with each check. As in app.page_review. */
export const REVIEW_DAYS = [7, 14, 30, 90] as const;
export type ReviewDays = (typeof REVIEW_DAYS)[number];

export type PageReview = {
  /** Of its own, 0 while nothing was ever set. The page keeps its version. */
  version: number;
  /** Null for a day that somebody named, and without one. */
  days: ReviewDays | null;
  /** YYYY-MM-DD, null while nobody is to check it. Until then it counts as checked. */
  dueOn: string | null;
  /** Whether that day has come in the time zone of the responsible person. */
  isDue: boolean;
  /** Null without a day, and once the account is gone for good. */
  responsible: {
    id: string;
    name: string;
    /** Without it whoever manages the place is told instead. */
    hasAccess: boolean;
  } | null;
};
