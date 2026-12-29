import { query } from "@/lib/db";

/**
 * Tells of the tokens that end soon at this moment, see app.tell_token_expiry. For the worker, which
 * calls it over and over: each end of a token is told once.
 */
export async function tellTokenExpiry(at: Date = new Date()): Promise<void> {
  await query("SELECT app.tell_token_expiry($1)", [at]);
}
