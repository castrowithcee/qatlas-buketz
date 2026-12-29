import { query } from "@/lib/db";

/**
 * Tells of the pages that are to be checked again at this moment, see app.tell_page_reviews. For the worker, which
 * calls it over and over: each day of a page is told once, and what was missed is told later.
 */
export async function tellPageReviews(at: Date = new Date()): Promise<void> {
  await query("SELECT app.tell_page_reviews($1)", [at]);
}
