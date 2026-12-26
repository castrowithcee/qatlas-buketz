import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { changingBase, type Protected } from "@/lib/bases/shared";
import { selectShownOn, type ShownOn } from "@/lib/bases/shown-on";
import { runAtEnd, withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  type TeamPlaceKind,
} from "@/lib/permissions";
import {
  instant,
  micros,
  personSql,
  restorableUntil,
  type EntryActor,
} from "@/lib/tasks/sql";
import { lockPlace } from "./members";

/**
 * The trash for places, for every kind of place. The database takes every right in a deleted place
 * from everybody, so all that is in it is gone at once and comes back as it was. Nothing in it is
 * touched. Only the operations here reach a deleted place, and only for a person who would manage
 * it without the trash: a token neither deletes nor restores one. When the time its workspace keeps
 * the trash is over (app.trash_until), it cannot be restored any more, and the worker deletes it for
 * good, see purge.ts.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.place_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedPlace = {
  id: string;
  kind: TeamPlaceKind;
  name: string;
  deletedAt: string;
  /** Always a person. */
  deletedBy: EntryActor;
  /** Null while nothing ends it. */
  restorableUntil: string | null;
  /** That of the place, which its deletion does not change. */
  version: number;
};
const COLUMNS = `x.place_id AS id, x.kind, COALESCE(p.name, t.name, b.name) AS name,
  ${instant("x.deleted_at")} AS "deletedAt",
  json_build_object('type', 'account', 'tokenName', NULL,
                    'account', ${personSql("x.deleted_by")}) AS "deletedBy",
  ${restorableUntil("x.workspace_id", "x.deleted_at")} AS "restorableUntil",
  COALESCE(p.version, t.version, b.version) AS version`;
const TABLES = `trashed_place x
  LEFT JOIN project p ON p.id = x.place_id
  LEFT JOIN teamspace t ON t.id = x.place_id
  LEFT JOIN base b ON b.id = x.place_id`;

/** Needs the open trash. Undefined also for a place that the actor may not restore. */
async function selectTrashed(
  client: PoolClient,
  kind: TeamPlaceKind,
  placeId: string,
): Promise<TrashedPlace | undefined> {
  const { rows } = await client.query<TrashedPlace>(
    `SELECT ${COLUMNS} FROM ${TABLES} WHERE x.place_id = $1 AND x.kind = $2`,
    [placeId, kind],
  );
  return rows[0];
}

/** Tells the accounts that lose the place or have it back. Call it last, like recordChange. */
const recordPlaceTrash = (client: PoolClient, placeId: string) =>
  runAtEnd(client, async () => {
    await client.query("SELECT app.record_place_trash($1)", [placeId]);
  });

type DeletionRefusal = { status: "not_found" | "forbidden" };

async function refuseDeletion(
  client: PoolClient,
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
): Promise<DeletionRefusal | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, kind, placeId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  return actor.tokenId === undefined && (await may("project.manage"))
    ? null
    : { status: "forbidden" };
}

/** What is in a place. What it holds none of by its kind is 0. */
export type PlaceContents = {
  tasks: number;
  /**
   * Of those the ones that stay in another project the actor sees. One in a personal area does not keep
   * a task of the team.
   */
  tasksElsewhere: number;
  pages: number;
  files: number;
  boards: number;
  tables: number;
  entries: number;
};

/** Of a base also where pages show it, otherwise null. */
export type PlaceDeletionPreview = {
  status: "ok";
  restorableUntil: string | null;
  shownOn: ShownOn | null;
} & PlaceContents;

/**
 * What would go into the trash with the place, and until when it could be restored if it were
 * deleted now. What is in the trash already is not counted. Refused like the deletion, changes
 * nothing.
 */
export function previewPlaceDeletion(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
): Promise<PlaceDeletionPreview | DeletionRefusal> {
  return withActingAccount(actor, async (client) => {
    const refused = await refuseDeletion(client, kind, actor, placeId);
    if (refused) return refused;
    const { rows } = await client.query<
      PlaceContents & { restorableUntil: string | null }
    >(
      `SELECT c.tasks, c.elsewhere AS "tasksElsewhere",
              (SELECT count(*)::integer FROM page WHERE place_id = pl.id AND deleted_at IS NULL) AS pages,
              (SELECT count(*)::integer FROM file WHERE place_id = pl.id AND deleted_at IS NULL) AS files,
              (SELECT count(*)::integer FROM board WHERE place_id = pl.id AND deleted_at IS NULL) AS boards,
              (SELECT count(*)::integer FROM base_table WHERE base_id = pl.id) AS tables,
              (SELECT count(*)::integer FROM base_entry WHERE base_id = pl.id) AS entries,
              ${restorableUntil("pl.workspace_id", "now()")} AS "restorableUntil"
         FROM place pl
        CROSS JOIN LATERAL (
          SELECT count(*)::integer AS tasks,
                 (count(*) FILTER (WHERE EXISTS (
                   SELECT 1 FROM task_project o
                    WHERE o.task_id = tp.task_id AND o.grants AND o.project_id <> tp.project_id)))::integer AS elsewhere
            FROM task_project tp JOIN task t ON t.id = tp.task_id AND t.deleted_at IS NULL
           WHERE tp.project_id = pl.id) c
        WHERE pl.id = $1`,
      [placeId],
    );
    return {
      status: "ok" as const,
      ...rows[0]!,
      shownOn:
        kind === "base" ? await selectShownOn(client, placeId, null) : null,
    };
  });
}

export type DeletePlaceResult =
  | { status: "deleted"; place: TrashedPlace }
  | DeletionRefusal
  /** Only of a base that is restricted, by whoever is not on its list. */
  | Protected
  | VersionConflict;

/**
 * Puts a place with everything in it into the trash. Tasks that are in another project as well stay
 * there. Needs project.manage in the place and a person.
 */
export function deletePlace(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  version: number,
): Promise<DeletePlaceResult> {
  if (!UUID.test(placeId)) return Promise.resolve({ status: "not_found" });
  return changingBase<DeletePlaceResult>(actor, async (client) => {
    await lockPlace(client, placeId);
    // After the lock: a deletion that committed meanwhile is seen here.
    const refused = await refuseDeletion(client, kind, actor, placeId);
    if (refused) return refused;
    const conflict = await lockVersion(client, kind, placeId, version);
    if (conflict) return conflict;
    await client.query("SELECT app.trash_place($1)", [placeId]);
    const place = await withTrash(client, () =>
      selectTrashed(client, kind, placeId),
    );
    await recordPlaceTrash(client, placeId);
    return { status: "deleted", place: place! };
  });
}

/** The time of the deletion in microseconds and the id of the last place of a page. */
export type PlaceTrashCursor = { key: string; id: string };

/**
 * The deleted places of a workspace that the actor may restore, the last deleted one first. Null
 * when the workspace does not exist for the actor.
 */
export function listTrashedPlaces(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: PlaceTrashCursor | null },
): Promise<{ items: TrashedPlace[]; next: PlaceTrashCursor | null } | null> {
  if (!UUID.test(workspaceId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const member = await client.query<{ member: boolean }>(
      "SELECT app.is_workspace_member($1) AS member",
      [workspaceId],
    );
    if (!member.rows[0]!.member) return null;
    const key = micros("x.deleted_at");
    // One extra row tells whether another page follows.
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedPlace }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM ${TABLES}
          WHERE x.workspace_id = $1
            AND ($2::bigint IS NULL OR (${key}, x.place_id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, x.place_id DESC
          LIMIT $4`,
        [
          workspaceId,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

export type RestorePlaceResult =
  | {
      status: "restored";
      place: { id: string; kind: TeamPlaceKind; name: string; version: number };
    }
  /** Also for a place that is not in the trash, or no longer, and for one the actor may not restore. */
  | { status: "not_found" }
  | VersionConflict;

/**
 * Takes a place out of the trash, with everything as it was. What had been deleted in it before
 * stays in its trash. Needs what project.manage in the place would take without the trash, and a
 * person. Whoever left the workspace meanwhile has no role in it any more, but its owners reach it.
 */
export function restorePlace(
  kind: TeamPlaceKind,
  actor: Actor,
  placeId: string,
  version: number,
): Promise<RestorePlaceResult> {
  if (!UUID.test(placeId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount<RestorePlaceResult>(actor, async (client) => {
    await lockPlace(client, placeId);
    const place = await withTrash(client, () =>
      selectTrashed(client, kind, placeId),
    );
    if (!place) return { status: "not_found" };
    if (place.version !== version) {
      return { status: "version_conflict", currentVersion: place.version };
    }
    await client.query("SELECT app.restore_place($1)", [placeId]);
    await recordPlaceTrash(client, placeId);
    const { id, name } = place;
    return { status: "restored", place: { id, kind, name, version } };
  });
}
