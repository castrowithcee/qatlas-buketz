import { query } from "@/lib/db";

/** Somebody else holds a lock for longer, or both waited for each other. Nothing was changed. */
const TRY_LATER = ["55P03", "40P01"];

async function unlessHeld<T>(sql: string, held: T): Promise<T> {
  try {
    const { rows } = await query<{ done: T }>(sql);
    return rows[0]!.done;
  } catch (error) {
    if (TRY_LATER.includes((error as { code?: string }).code ?? "")) {
      return held;
    }
    throw error;
  }
}

/**
 * Renews the next few entries of the search index, if a rebuild was asked for. For the worker, which
 * may be stopped at any time. Returns the kind of the objects, or null if there is nothing to do for
 * now.
 */
export const rebuildSearchStep = () =>
  unlessHeld<string | null>("SELECT app.rebuild_search_step() AS done", null);

/** Makes the entries of the next few messages of the chat. As well for the worker. Returns whether to go on at once. */
export const indexMessages = () =>
  unlessHeld("SELECT app.rebuild_chat_search_step() AS done", false);

/**
 * Indexes the next few entries of bases that were written many at once. For the worker as well. Returns
 * whether to go on at once.
 */
export const indexWaitingEntries = () =>
  unlessHeld("SELECT app.index_waiting_entries() AS done", false);

/** Removes some of the words that no object holds any more. Returns whether to go on at once. */
export async function removeUnusedWords(): Promise<boolean> {
  const { rows } = await query<{ more: boolean }>(
    "SELECT app.remove_unused_words() AS more",
  );
  return rows[0]!.more;
}
