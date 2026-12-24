import { query } from "@/lib/db";

/** Somebody else holds a lock for longer, or both waited for each other. Nothing was changed. */
const TRY_LATER = ["55P03", "40P01"];

/**
 * Renews the next few entries of the search index, if a rebuild was asked for. For the worker, which
 * may be stopped at any time. Returns the kind of the objects, or null if there is nothing to do for
 * now.
 */
export async function rebuildSearchStep(): Promise<string | null> {
  try {
    const { rows } = await query<{ kind: string | null }>(
      "SELECT app.rebuild_search_step() AS kind",
    );
    return rows[0]!.kind;
  } catch (error) {
    if (TRY_LATER.includes((error as { code?: string }).code ?? "")) {
      return null;
    }
    throw error;
  }
}

/** Removes some of the words that no object holds any more. Returns whether to go on at once. */
export async function removeUnusedWords(): Promise<boolean> {
  const { rows } = await query<{ more: boolean }>(
    "SELECT app.remove_unused_words() AS more",
  );
  return rows[0]!.more;
}
