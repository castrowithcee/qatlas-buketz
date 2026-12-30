import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { enqueueAfterChange } from "@/lib/jobs";
import { entryActor, instant, isNewActor } from "@/lib/tasks/sql";
import type { Source, StoredChange } from "./collab";
import { FORMAT_VERSION } from "./format/types";
import { typeSql } from "./page-types";
import { labelsSql } from "./read";

/** How the content of a page is stored: a log of changes with checkpoints, see app.page_head. */

/** A new checkpoint is due when the changes since the last one reach either of them. */
const CHECKPOINT_CHANGES = 500;
const CHECKPOINT_BYTES = 256 * 1024;

/** The Yjs state of a page without any block. */
export const EMPTY_STATE = Uint8Array.of(0, 0);

/** The job that follows the content of a page. Its payload names the page. */
export const PAGE_CONTENT_JOB = "page_content";

/** The job that saves a version of a page once it rests. Its payload is the same. */
export const PAGE_VERSION_JOB = "page_version";

/** Lets the worker save a version of what was changed. Call it with every change, whoever made it. */
export const saveSoon = (client: PoolClient, pageId: string): Promise<void> =>
  enqueueAfterChange(
    client,
    PAGE_VERSION_JOB,
    pageId,
    { pageId },
    { after: "5 minutes", latest: "30 minutes" },
  );

/** Lets the worker follow the current content. */
export const followSoon = (client: PoolClient, pageId: string): Promise<void> =>
  enqueueAfterChange(client, PAGE_CONTENT_JOB, pageId, { pageId });

export type StoredRevision = {
  placeId: string;
  /** The revision the page has now. */
  current: number;
  /** Null when not everything it consists of is there any more. */
  source: Source | null;
  /** Whether a change may be based on it: the current one, any other for a day after its successor. */
  isBase: boolean;
};

/**
 * A revision of the content, the current one without a number. Null when the actor does not see the
 * page. One statement and thereby one snapshot. Only who may edit sees older revisions.
 */
export async function selectRevision(
  client: PoolClient,
  pageId: string,
  revision?: number,
): Promise<StoredRevision | null> {
  const { rows } = await client.query<{
    id: string;
    placeId: string;
    current: number;
    revision: number;
    isBase: boolean;
    markdown: string | null;
    stateRevision: number | null;
    format: number;
    state: Uint8Array;
    updates: Uint8Array[];
  }>(
    `SELECT p.id, p.place_id AS "placeId", h.revision AS current, t.revision,
            t.revision = h.revision OR COALESCE(
              (SELECT c.created_at > now() - interval '24 hours' FROM page_change c
                WHERE c.page_id = p.id AND c.revision = t.revision + 1), false) AS "isBase",
            CASE WHEN h.state_revision IS NULL THEN v.content END AS markdown,
            s.revision AS "stateRevision", s.format, s.state,
            ARRAY(SELECT c.yjs_update FROM page_change c
                   WHERE c.page_id = p.id AND c.revision > s.revision AND c.revision <= t.revision
                   ORDER BY c.revision) AS updates
       FROM page p
       JOIN page_head h ON h.page_id = p.id
       LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version
      CROSS JOIN LATERAL (SELECT COALESCE($2::integer, h.revision) AS revision) t
       LEFT JOIN LATERAL (
         SELECT x.revision, x.format, x.state FROM page_state x
          WHERE x.page_id = p.id AND x.revision <= t.revision
          ORDER BY x.revision DESC LIMIT 1) s ON true
      WHERE p.id = $1`,
    [pageId, revision ?? null],
  );
  const row = rows[0];
  if (!row) return null;
  const { id, placeId, current, isBase, markdown } = row;
  let source: Source | null = null;
  if (markdown !== null) source = { format: 0, pageId: id, markdown };
  else if (
    row.stateRevision !== null &&
    row.updates.length === row.revision - row.stateRevision
  ) {
    source = { format: row.format, updates: [row.state, ...row.updates] };
  }
  return { placeId, current, source, isBase };
}

/**
 * What was stored after a revision: every change since then, or the whole current state where the
 * actor does not see all of them any more. Null when the actor does not see the page.
 */
export async function selectSince(
  client: PoolClient,
  pageId: string,
  revision: number,
): Promise<{ current: number; updates: Uint8Array[] } | null> {
  const { rows } = await client.query<{
    current: number;
    updates: Uint8Array[];
  }>(
    `SELECT h.revision AS current,
            ARRAY(SELECT c.yjs_update FROM page_change c
                   WHERE c.page_id = h.page_id AND c.revision > $2 ORDER BY c.revision) AS updates
       FROM page_head h WHERE h.page_id = $1`,
    [pageId, revision],
  );
  const since = rows[0];
  if (!since || since.updates.length === since.current - revision) {
    return since ?? null;
  }
  const stored = await selectRevision(client, pageId);
  if (!stored) return null;
  if (!stored.source || !("updates" in stored.source)) {
    throw new Error("The stored page cannot be read");
  }
  return { current: stored.current, updates: stored.source.updates };
}

/** The labels of an entry of page_version by id. One from before pages had labels has that of its type. */
export const versionLabelIds = (v: string) => `COALESCE(${v}.label_ids,
  ARRAY(SELECT t.label_id FROM page_type t WHERE t.id = ${v}.type_id AND t.label_id IS NOT NULL))`;
export const VERSION_LABELS = `${labelsSql(versionLabelIds("v"))} AS labels`;
export const VERSION_TYPE = `${typeSql("v.workspace_id", versionLabelIds("v"))} AS type`;
/** Of a PageVersion, from a row v of page_version. */
export const VERSION_COLUMNS = `v.number, v.title, ${VERSION_LABELS},
  ${VERSION_TYPE}, v.field_values AS "customFields", v.reason, v.name, v.format, v.revision,
  (SELECT COALESCE(json_agg(${entryActor("a", "account_id")} ORDER BY a.position), '[]'::json)
     FROM page_version_actor a WHERE a.page_id = v.page_id AND a.number = v.number
      AND ${isNewActor("page_version_actor", "page_id")}) AS actors,
  ${instant("v.created_at")} AS "createdAt"`;
/** An entry that only tells of a new title, labels or values of fields is no version. */
export const VERSION_HAS_CONTENT =
  "(v.content IS NOT NULL OR v.blocks IS NOT NULL)";
/**
 * Whether the row is one of the history that the actor may see. Row level security hides the others,
 * but for the text that a page of Markdown has now.
 */
export const versionIsSeen = (v: string) =>
  `app.sees_page_past(${v}.page_id, COALESCE(${v}.last_change_at, ${v}.created_at))`;

export type PageRow = { id: string; workspaceId: string };

/** The page has a checkpoint of this revision from now on. Needs the lock of its head. */
export async function insertCheckpoint(
  client: PoolClient,
  page: PageRow,
  revision: number,
  state: Uint8Array,
): Promise<void> {
  await client.query(
    `INSERT INTO page_state (page_id, workspace_id, revision, format, state)
     VALUES ($1, $2, $3, $4, $5)`,
    [page.id, page.workspaceId, revision, FORMAT_VERSION, state],
  );
  await client.query(
    "UPDATE page_head SET state_revision = $2 WHERE page_id = $1",
    [page.id, revision],
  );
}

/**
 * Adds a change with its actor as the next revision and returns that. Needs the lock of the head
 * and a checkpoint.
 */
export async function insertChange(
  client: PoolClient,
  actor: Actor,
  page: PageRow,
  change: StoredChange,
): Promise<number> {
  await client.query(
    "UPDATE page_head SET revision = revision + 1 WHERE page_id = $1",
    [page.id],
  );
  await client.query(
    `INSERT INTO page_change
       (page_id, workspace_id, revision, yjs_update, blocks, created_by, created_by_token)
     SELECT page_id, workspace_id, revision, $2::bytea, $3::text[], $4::uuid, $5::uuid
       FROM page_head WHERE page_id = $1`,
    [
      page.id,
      change.update,
      change.blocks,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
  const { rows } = await client.query<{ revision: number; isDue: boolean }>(
    // An older format says that an app without the newer types may edit the page, which would lose them.
    `SELECT h.revision,
            (SELECT count(*) >= $2 OR sum(octet_length(c.yjs_update)) >= $3 FROM page_change c
              WHERE c.page_id = h.page_id AND c.revision > h.state_revision)
            OR (SELECT s.format < $4 FROM page_state s
                 WHERE s.page_id = h.page_id AND s.revision = h.state_revision) AS "isDue"
       FROM page_head h WHERE h.page_id = $1`,
    [page.id, CHECKPOINT_CHANGES, CHECKPOINT_BYTES, FORMAT_VERSION],
  );
  const { revision, isDue } = rows[0]!;
  if (isDue) await insertCheckpoint(client, page, revision, change.state);
  // Instead of recordChange, which would lock the changes of the whole workspace each time.
  await followSoon(client, page.id);
  await saveSoon(client, page.id);
  return revision;
}
