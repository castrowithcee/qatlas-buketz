import type { PoolClient } from "pg";

/** What a move or a restoration changes for public links. Facts and a number, never a link. */
export type PublicChange = {
  /** Public shares of the pages that go. They end for good. */
  ending: number;
  /** A link that stays shows the pages now and does not afterwards. */
  hidden: boolean;
  /** Everybody can read the pages there, without an account. */
  opened: boolean;
};
export const NO_PUBLIC_CHANGE: PublicChange = {
  ending: 0,
  hidden: false,
  opened: false,
};

/** app.public_marks tells it to whoever sees the place, without the right to manage it. */
const MARKS = `marks AS (
  SELECT m.place_id, m.page_id FROM place pl
   CROSS JOIN LATERAL app.public_marks(pl.workspace_id) m WHERE pl.id = $1)`;
/** Whether a page below the pages of `above` in the place $1 is public. */
const OPENED = `EXISTS (SELECT 1 FROM marks WHERE (page_id IS NULL AND place_id = $1)
  OR page_id IN (SELECT id FROM above))`;

/**
 * For pages that leave their place. `topIds` are the topmost of `pageIds`, which are all that go.
 * The actor has to edit where they are and where they go.
 */
export async function selectPublicChange(
  client: PoolClient,
  topIds: string[],
  pageIds: string[],
  target: { placeId: string; parentId?: string | null },
): Promise<PublicChange> {
  const { rows } = await client.query<PublicChange>(
    `WITH RECURSIVE ${MARKS},
     above (id) AS (
       SELECT $2::uuid
       UNION
       SELECT p.parent_id FROM above a JOIN page p ON p.id = a.id WHERE p.parent_id IS NOT NULL
     ),
     staying (id) AS (
       SELECT p.parent_id FROM page p WHERE p.id = ANY ($3::uuid[])
       UNION
       SELECT p.parent_id FROM staying s JOIN page p ON p.id = s.id
     ),
     source_marks AS (
       SELECT m.place_id, m.page_id FROM page t JOIN place pl ON pl.id = t.place_id
        CROSS JOIN LATERAL app.public_marks(pl.workspace_id) m WHERE t.id = ANY ($3::uuid[])
     )
     SELECT (SELECT count(DISTINCT page_id)::integer FROM source_marks
              WHERE page_id = ANY ($4::uuid[])) AS ending,
            EXISTS (SELECT 1 FROM source_marks m
                     WHERE m.page_id IN (SELECT id FROM staying) AND m.page_id <> ALL ($4::uuid[]))
              OR EXISTS (SELECT 1 FROM source_marks m JOIN page t ON t.place_id = m.place_id
                          WHERE m.page_id IS NULL AND t.id = ANY ($3::uuid[])) AS hidden,
            ${OPENED} AS opened`,
    [target.placeId, target.parentId ?? null, topIds, pageIds],
  );
  return rows[0]!;
}

/**
 * Whether a page in the trash is public once it is back in the place: below its former parent when
 * that is its own place, else at the top. Needs the open trash.
 */
export async function selectPublicReturn(
  client: PoolClient,
  pageId: string,
  placeId: string,
): Promise<PublicChange> {
  const { rows } = await client.query<{ opened: boolean }>(
    `WITH RECURSIVE ${MARKS},
     above (id) AS (
       SELECT m.id FROM page c
         JOIN page m ON m.id = COALESCE(c.parent_id, c.restore_parent_id) AND m.place_id = c.place_id
        WHERE c.id = $2 AND c.place_id = $1 AND m.deleted_at IS NULL
       UNION
       SELECT p.id FROM above a JOIN page c ON c.id = a.id JOIN page p ON p.id = c.parent_id
        WHERE p.deleted_at IS NULL
     )
     SELECT ${OPENED} AS opened`,
    [placeId, pageId],
  );
  return { ...NO_PUBLIC_CHANGE, opened: rows[0]!.opened };
}
