import { query } from "@/lib/db";

/**
 * Tells of the deadlines that are due at this moment, see app.tell_deadlines. For the worker, which
 * calls it over and over: whatever was told once is not told again.
 */
export async function tellDeadlines(at: Date = new Date()): Promise<void> {
  await query("SELECT app.tell_deadlines($1)", [at]);
}
