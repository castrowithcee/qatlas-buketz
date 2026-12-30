import type { PoolClient } from "pg";
import { PAGE_VERSION_JOB } from "./content-sql";
import type { SaveReason } from "./rules";

/**
 * Saving a version of a page: its blocks with title, labels, values of fields and everybody who contributed since the
 * version before. The log of the changes may be deleted up to the revision that a version holds.
 */

/** The content of one revision, with the blocks as JSON like that of `openPage`. */
export type PageState = { revision: number; json: string };

/**
 * Saves the content as a version inside a transaction that writes. Only `requested` always adds one
 * and takes a name, the others return null when nothing is new. Needs the right to edit, and the row
 * of the page locked against changes of its title (FOR KEY SHARE is enough).
 *
 * Without the content it is the current one, if a version or page_content holds it already. If not,
 * nothing is saved and it is left to the job of the page.
 */
export async function saveVersion(
  client: PoolClient,
  pageId: string,
  state: PageState | null,
  reason: SaveReason,
  name: string | null = null,
): Promise<number | null> {
  const { rows } = await client.query<{ number: number | null }>(
    "SELECT app.save_page_version($1, $2, $3::jsonb, $4, $5) AS number",
    [pageId, state?.revision ?? null, state?.json ?? null, reason, name],
  );
  const { number } = rows[0]!;
  if (number !== null) {
    // Otherwise the next change would inherit the time of the first one that is saved now.
    await client.query(
      `DELETE FROM job j USING page_head h
        WHERE h.page_id = $1 AND h.revision = h.covered_revision
          AND j.type = $2 AND j.key = h.page_id::text AND j.status = 'queued'`,
      [pageId, PAGE_VERSION_JOB],
    );
  }
  return number;
}
