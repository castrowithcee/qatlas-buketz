import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { shortIdSql } from "@/lib/tasks/short-id";
import { UUID, type Link } from "./read";
import { recordLinkChanges } from "./store";

/**
 * Links made by hand between pages, boards and tasks of a workspace, but not between two tasks.
 * Making one needs project.edit at one end and sight of the other, removing it the same. Who does
 * not see an end cannot name it.
 */

export type LinkEnd = { kind: "page" | "task" | "board"; id: string };

type End = { workspaceId: string; editable: boolean };

const END_SQL: Record<LinkEnd["kind"], string> = {
  page: `SELECT workspace_id AS "workspaceId",
                app.has_place_permission(place_id, 'project.edit') AS editable
           FROM page WHERE id = $1 AND deleted_at IS NULL`,
  task: `SELECT workspace_id AS "workspaceId",
                app.has_task_permission(id, 'project.edit') AS editable
           FROM task WHERE id = $1 AND deleted_at IS NULL`,
  board: `SELECT workspace_id AS "workspaceId",
                app.has_place_permission(place_id, 'project.edit') AS editable
           FROM board WHERE id = $1 AND deleted_at IS NULL`,
};
const TITLE = { page: "title", task: "title", board: "name" } as const;

async function selectEnd(
  client: PoolClient,
  { kind, id }: LinkEnd,
): Promise<End | null> {
  if (!UUID.test(id)) return null;
  const { rows } = await client.query<End>(END_SQL[kind], [id]);
  return rows[0] ?? null;
}

export type LinkRefusal = {
  status:
    | "not_found"
    /** The other end does not exist for the actor. */
    | "target_not_found"
    | "forbidden"
    | "other_workspace"
    /** The object itself, or two tasks. */
    | "unsupported";
};

async function checkEnds(
  client: PoolClient,
  from: LinkEnd,
  to: LinkEnd,
): Promise<{ status: "ok"; workspaceId: string } | LinkRefusal> {
  const source = await selectEnd(client, from);
  if (!source) return { status: "not_found" };
  const target = await selectEnd(client, to);
  if (!target) return { status: "target_not_found" };
  if (!source.editable && !target.editable) return { status: "forbidden" };
  if (source.workspaceId !== target.workspaceId) {
    return { status: "other_workspace" };
  }
  if (
    from.id.toLowerCase() === to.id.toLowerCase() ||
    (from.kind === "task" && to.kind === "task")
  ) {
    return { status: "unsupported" };
  }
  return { status: "ok", workspaceId: source.workspaceId };
}

const column = (side: "source" | "target", { kind }: LinkEnd) =>
  `${side}_${kind}_id`;

/** Makes a link at the first end. One that is there already, either way round, stays as it is. */
export function addLink(
  actor: Actor,
  from: LinkEnd,
  to: LinkEnd,
): Promise<{ status: "ok"; link: Link } | LinkRefusal> {
  return withActingAccount(actor, async (client) => {
    const ends = await checkEnds(client, from, to);
    if (ends.status !== "ok") return ends;
    const added = await client.query(
      `INSERT INTO object_link
         (workspace_id, ${column("source", from)}, ${column("target", to)}, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [
        ends.workspaceId,
        from.id,
        to.id,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    const link = await selectManual(client, from, to);
    if (added.rowCount) await recordLinkChanges(client, [from, to], from.id);
    return { status: "ok" as const, link };
  });
}

/** The link by hand between the two as the first one shows it. */
async function selectManual(
  client: PoolClient,
  from: LinkEnd,
  to: LinkEnd,
): Promise<Link> {
  const id = to.id.toLowerCase();
  const { rows } = await client.query<Link>(
    `SELECT CASE WHEN source_id = $1 THEN 'outgoing' ELSE 'incoming' END AS direction,
            origin, $3::text AS kind, $2::uuid AS id,
            (SELECT ${TITLE[to.kind]} FROM ${to.kind} WHERE id = $2) AS title,
            ${to.kind === "task" ? shortIdSql("$2::uuid") : "NULL"} AS "shortId"
       FROM link_end
      WHERE origin = 'manual'
        AND ((source_id = $1 AND target_id = $2) OR (source_id = $2 AND target_id = $1))`,
    [from.id, id, to.kind],
  );
  return rows[0]!;
}

/** Removes the link by hand between the two. What a text names stays. */
export function removeLink(
  actor: Actor,
  from: LinkEnd,
  to: LinkEnd,
): Promise<{ status: "removed" | "link_not_found" } | LinkRefusal> {
  return withActingAccount(actor, async (client) => {
    const ends = await checkEnds(client, from, to);
    if (ends.status !== "ok") return ends;
    const removed = await client.query<{ source: string }>(
      `DELETE FROM object_link
        WHERE (${column("source", from)} = $1 AND ${column("target", to)} = $2)
           OR (${column("source", to)} = $2 AND ${column("target", from)} = $1)
        RETURNING COALESCE(source_page_id, source_task_id, source_board_id) AS source`,
      [from.id, to.id],
    );
    const link = removed.rows[0];
    if (!link) return { status: "link_not_found" as const };
    await recordLinkChanges(client, [from, to], link.source);
    return { status: "removed" as const };
  });
}
