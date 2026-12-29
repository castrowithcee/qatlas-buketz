import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  clientHasPlacePermission,
  clientHasWorkspacePermission,
} from "@/lib/permissions";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import { recordFileChange } from "@/lib/sync";
import { shortIdSql } from "@/lib/tasks/short-id";
import { utcDate } from "@/lib/tasks/sql";
import type { FilePlace } from "./index";
import {
  FILE_MOVE_MAX_ITEMS,
  QUIET_DAYS,
  type DispensableList,
  type UseReason,
} from "./rules";
import {
  ITEM,
  lockAround,
  lockFiles,
  placesOf,
  trashLockedFiles,
  type Item,
  type TrashedFile,
} from "./trash";
import type { FileUsage } from "./usages";

/**
 * Files that are probably not needed any more, for whoever manages their place, and for an owner in
 * all places of the team. The database decides who that is and what they learn of the uses, see
 * app.file_uses and app.tell_file_uses.
 *
 * What only the personal area of somebody else uses looks unused: nothing may tell that there is
 * something. Whoever shows these lists therefore always says that personal areas are left out.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Objects that are named of the uses of a file, the others are counted. */
const NAMED_USES = 5;

export type FileUse = Omit<FileUsage, "kind"> & {
  /** Of a project, teamspace or base its own texts. */
  kind: FileUsage["kind"] | "app" | "base" | "project" | "teamspace";
  /** The strongest one. */
  reason: Extract<UseReason, "content" | "comment" | "earlier_version">;
};

export type FileUses = {
  /** Null when nothing needs the file. Otherwise it stands for all that is told here, see trashDispensableFiles. */
  state: string | null;
  reasons: UseReason[];
  /** Some of the objects that the actor sees. */
  items: FileUse[];
  /** How many more of them there are. */
  more: number;
  /** Objects that need it in places the actor does not see. */
  hidden: number;
  /** Something needs it of which nothing else is told. */
  elsewhere: boolean;
};

export type DispensableFile = {
  id: string;
  name: string;
  contentType: string;
  version: number;
  /** Calendar date of the current version in UTC. */
  updatedOn: string;
  placeKind: FilePlace["kind"];
  placeId: string;
  placeName: string;
  folderId: string | null;
  /** Of all released versions together, in bytes. */
  size: number;
  /** Earlier versions that can be deleted, and their size. */
  oldVersions: number;
  oldSize: number;
  /** Without today, and without the time in a place whose history the actor does not see. */
  opens: number;
  /** Calendar date in UTC. */
  lastOpenedOn: string | null;
  uses: FileUses;
};

/** What the last file of a part frees, and its id. */
export type DispensableCursor = { freed: string; id: string };
export type DispensableFiles = {
  status: "ok";
  items: DispensableFile[];
  next: DispensableCursor | null;
  /** The first day whose opens are complete. Before `QUIET_DAYS` have passed, nothing counts as forgotten. */
  opensSince: string;
  /** Of the whole list. Only on the first part. size is what deleting all of it would free. */
  total?: { files: number; size: number };
};

const USES = `json_build_object('state', u.state, 'reasons', u.reasons, 'hidden', u.hidden,
  'elsewhere', u.elsewhere, 'items', u.objects, 'more', u.more)`;

type ToldUses = Omit<FileUses, "items"> & {
  items: Pick<FileUse, "kind" | "id" | "placeId" | "reason">[];
};

/** Adds what the objects are called, as the actor sees them. */
async function nameUses(
  client: PoolClient,
  told: ToldUses[],
): Promise<FileUses[]> {
  const objects = told.flatMap(({ items }, n) =>
    items.map((item, i) => ({ n, i, ...item })),
  );
  if (objects.length === 0) return told.map((uses) => ({ ...uses, items: [] }));
  const { rows } = await client.query<{ n: number; use: FileUse }>(
    `SELECT o.n, json_build_object('kind', o.kind, 'id', o.id, 'title', x.title,
              'shortId', CASE WHEN o.kind = 'task' THEN ${shortIdSql("o.id")} END, 'symbol', x.symbol,
              'placeKind', pl.kind, 'placeId', pl.id,
              'placeName', COALESCE(pr.name, ts.name, bs.name, app.personal_name(pl.id)),
              'tableId', x.table_id, 'reason', o.reason) AS use
       FROM jsonb_to_recordset($1::jsonb)
              AS o (n integer, i integer, kind text, id uuid, "placeId" uuid, reason text)
       JOIN place pl ON pl.id = o."placeId"
       LEFT JOIN project pr ON pr.id = pl.id
       LEFT JOIN teamspace ts ON ts.id = pl.id
       LEFT JOIN base bs ON bs.id = pl.id
      CROSS JOIN LATERAL (
        SELECT t.title, NULL::json AS symbol, NULL::uuid AS table_id FROM task t
         WHERE o.kind = 'task' AND t.id = o.id
        UNION ALL
        SELECT p.title, ${pageSymbolSql("p.id")}, NULL FROM page p WHERE o.kind = 'page' AND p.id = o.id
        UNION ALL
        SELECT b.name, ${pageSymbolSql("b.id")}, NULL FROM board b WHERE o.kind = 'board' AND b.id = o.id
        UNION ALL
        SELECT COALESCE((SELECT app.base_entry_name(n.id, n.type, e.doc, n.conversion_id, e.converted) #>> '{}'
                           FROM base_field n WHERE n.table_id = e.table_id ORDER BY n.position, n.id LIMIT 1), ''),
               NULL, e.table_id
          FROM base_entry e WHERE o.kind = 'entry' AND e.id = o.id
        UNION ALL
        SELECT a.name, NULL, NULL FROM base_app a WHERE o.kind = 'app' AND a.id = o.id
        UNION ALL
        SELECT COALESCE(pr.name, ts.name, bs.name), NULL, NULL
         WHERE o.kind IN ('project', 'teamspace', 'base')
      ) x
      ORDER BY o.n, o.i`,
    [JSON.stringify(objects)],
  );
  const named = told.map((uses): FileUses => ({ ...uses, items: [] }));
  for (const { n, use } of rows) {
    named[n]!.items.push({ ...use, symbol: pageSymbol(use.symbol) });
  }
  // What has gone meanwhile has no name any more.
  told.forEach(({ items }, n) => {
    named[n]!.more += items.length - named[n]!.items.length;
  });
  return named;
}

async function selectUses(
  client: PoolClient,
  fileIds: string[],
): Promise<Map<string, FileUses>> {
  const { rows } = await client.query<{ id: string; uses: ToldUses }>(
    `SELECT u.file_id AS id, ${USES} AS uses FROM app.tell_file_uses($1::uuid[], $2) u`,
    [fileIds, NAMED_USES],
  );
  const named = await nameUses(
    client,
    rows.map(({ uses }) => uses),
  );
  return new Map(rows.map(({ id }, i) => [id, named[i]!]));
}

/**
 * The files of a place, or of all places of the team in a workspace, that are probably not needed
 * any more, those that free the most first. Without files that the virus scan holds back.
 */
export function listDispensableFiles(
  actor: Actor,
  scope: FilePlace | { kind: "workspace"; id: string },
  input: {
    list: DispensableList;
    limit: number;
    after: DispensableCursor | null;
  },
): Promise<DispensableFiles | { status: "not_found" | "forbidden" }> {
  return withActingAccount(actor, async (client) => {
    if (!UUID.test(scope.id)) return { status: "not_found" as const };
    if (scope.kind === "workspace") {
      const { rows } = await client.query<{ member: boolean }>(
        "SELECT app.is_workspace_member($1) AS member",
        [scope.id],
      );
      if (!rows[0]!.member) return { status: "not_found" as const };
      if (
        !(await clientHasWorkspacePermission(client, scope.id, "places.manage"))
      ) {
        return { status: "forbidden" as const };
      }
    } else {
      const may = (permission: "project.view" | "project.manage") =>
        clientHasPlacePermission(client, scope.kind, scope.id, permission);
      if (!(await may("project.view"))) return { status: "not_found" as const };
      if (!(await may("project.manage"))) {
        return { status: "forbidden" as const };
      }
    }
    type Listed = {
      freed: string;
      totalFiles: number | null;
      totalSize: number | null;
      file: Omit<DispensableFile, "uses">;
    };
    const { rows } = await client.query<Listed>(
      `SELECT l.freed::text AS freed, l.total_files::double precision AS "totalFiles",
              l.total_freed::double precision AS "totalSize",
              json_build_object('id', f.id, 'name', v.name, 'contentType', v.content_type, 'version', v.number,
                'updatedOn', ${utcDate("v.created_at")}, 'placeKind', pl.kind, 'placeId', pl.id,
                'placeName', COALESCE(pr.name, ts.name, b.name, app.personal_name(pl.id)), 'folderId', f.folder_id,
                'size', l.bytes, 'oldVersions', l.old_versions, 'oldSize', l.old_bytes) AS file
         FROM app.list_dispensable_files($1, $2, $3, $4, $5, $6, $7) WITH ORDINALITY l
         JOIN file f ON f.id = l.id
         JOIN file_version v ON v.file_id = f.id AND v.number = f.version
         JOIN place pl ON pl.id = f.place_id
         LEFT JOIN project pr ON pr.id = pl.id
         LEFT JOIN teamspace ts ON ts.id = pl.id
         LEFT JOIN base b ON b.id = pl.id
        ORDER BY l.ordinality`,
      [
        scope.kind === "workspace" ? scope.id : null,
        scope.kind === "workspace" ? null : scope.id,
        input.list,
        QUIET_DAYS,
        input.after?.freed ?? null,
        input.after?.id ?? null,
        // One extra row tells whether another part follows.
        input.limit + 1,
      ],
    );
    const part = rows.slice(0, input.limit);
    const last = part.at(-1);
    const fileIds = part.map(({ file }) => file.id);
    const uses = await selectUses(client, fileIds);
    const opens = await client.query<{ id: string; opens: number; on: string }>(
      `SELECT file_id AS id, opens::double precision AS opens, last_day::text AS on
         FROM app.tell_file_opens($1::uuid[])`,
      [fileIds],
    );
    const opensOf = new Map(opens.rows.map((row) => [row.id, row]));
    const since = await client.query<{ day: string }>(
      "SELECT app.file_opens_counted_since()::text AS day",
    );
    return {
      status: "ok" as const,
      items: part.map(({ file }) => ({
        ...file,
        opens: opensOf.get(file.id)?.opens ?? 0,
        lastOpenedOn: opensOf.get(file.id)?.on ?? null,
        uses: uses.get(file.id)!,
      })),
      next:
        last && rows.length > input.limit
          ? { freed: last.freed, id: last.file.id }
          : null,
      opensSince: since.rows[0]!.day,
      ...(!input.after && {
        total: {
          files: rows[0]?.totalFiles ?? 0,
          size: rows[0]?.totalSize ?? 0,
        },
      }),
    };
  });
}

export type KeptReason =
  /** It does not exist for the actor, is in the trash or has not been released. */
  | "not_found"
  /** The actor does not manage its place, or may not edit there. */
  | "forbidden"
  /** It lies in an archived base. */
  | "archived"
  /** It has moved to another place just now. */
  | "elsewhere"
  /** Something needs it, and the actor did not say that they know. */
  | "used"
  /** Something else needs it than what the actor has seen. */
  | "uses_changed";

export type KeptFile = {
  id: string;
  reason: KeptReason;
  /** As they are now, for the last two reasons. */
  uses?: FileUses;
};

/**
 * Locks the files for a change and sorts out those that it does not concern. Between the answer and
 * the end of the transaction nobody attaches one of the others, moves it or makes anything name it.
 */
async function lockManaged(
  client: PoolClient,
  ids: string[],
): Promise<{ held: string[]; kept: KeptFile[] }> {
  const select = async () => {
    const { rows } = await client.query<Item & { isManaged: boolean }>(
      `SELECT ${ITEM},
              f.place_id IN (SELECT app.places_with_permission('project.edit'))
                AND f.place_id IN (SELECT app.places_with_permission('project.manage')) AS "isManaged"
         FROM file f WHERE f.id = ANY ($1::uuid[]) AND f.deleted_at IS NULL AND f.only_for IS NULL`,
      [ids],
    );
    return new Map(rows.map((row) => [row.id, row]));
  };
  const before = [...(await select()).values()].filter((it) => it.isManaged);
  const locked = placesOf(before);
  await lockAround(client, before, locked);
  await client.query(`SET LOCAL lock_timeout = '${LOCK_WAIT}'`);
  await lockFiles(
    client,
    before.map(({ id }) => id),
  );
  await client.query("SET LOCAL lock_timeout TO DEFAULT");
  const now = await select();
  const kept = ids.flatMap((id): KeptFile[] => {
    const item = now.get(id);
    const reason: KeptReason | null = !item
      ? "not_found"
      : !item.isManaged
        ? "forbidden"
        : !locked.includes(item.placeId)
          ? "elsewhere"
          : item.isInArchivedBase
            ? "archived"
            : null;
    return reason ? [{ id, reason }] : [];
  });
  const out = new Set(kept.map(({ id }) => id));
  return { held: ids.filter((id) => !out.has(id)), kept };
}

/** Shorter than PostgreSQL waits before it looks for a deadlock and then ends one of the two, perhaps the other one. */
const LOCK_WAIT = "200ms";
const MAX_ATTEMPTS = 10;
/** Waited too long for a lock, and deadlock: the attempt did nothing and may run again. */
const RETRYABLE = new Set(["55P03", "40P01"]);

/**
 * Tidying up can wait, whoever writes cannot: one transaction may name several files in any order, and
 * holds each from then on. So nobody here waits for one file for long while holding others. When that
 * takes too long, everything is let go, and starts over once each file was free.
 */
async function tidyUp<T>(
  actor: Actor,
  ids: string[],
  change: (
    client: PoolClient,
    locked: { held: string[]; kept: KeptFile[] },
  ) => Promise<T>,
): Promise<T> {
  // Back to a savepoint, not to the start: a call of the API goes on in the transaction of its request.
  return withActingAccount(actor, async (client) => {
    for (let attempt = 1; ; attempt++) {
      await client.query("SAVEPOINT tidy_up");
      try {
        const result = await change(client, await lockManaged(client, ids));
        await client.query("RELEASE SAVEPOINT tidy_up");
        return result;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (attempt === MAX_ATTEMPTS || !code || !RETRYABLE.has(code)) {
          throw error;
        }
      }
      await client.query("ROLLBACK TO SAVEPOINT tidy_up");
      for (const id of ids) {
        await lockFiles(client, [id]);
        await client.query("ROLLBACK TO SAVEPOINT tidy_up");
      }
      await client.query("RELEASE SAVEPOINT tidy_up");
    }
  });
}

/** Each once, in the form of the database. Null when the request cannot be right. */
function checkFiles<T extends { id: string }>(files: T[]): T[] | null {
  const byId = new Map(
    files.map((file) => [file.id.toLowerCase(), file] as const),
  );
  if (byId.size === 0 || byId.size > FILE_MOVE_MAX_ITEMS) return null;
  return [...byId].every(([id]) => UUID.test(id))
    ? [...byId].map(([id, file]) => ({ ...file, id }))
    : null;
}

/**
 * Puts those of the files into the trash that nothing needs, or that are needed exactly as the actor
 * has seen it: `usesState` is the state of the uses they were shown. All others stay, with the reason.
 */
export async function trashDispensableFiles(
  actor: Actor,
  files: { id: string; usesState?: string | null }[],
): Promise<
  | { status: "ok"; deleted: TrashedFile[]; kept: KeptFile[] }
  | { status: "invalid" }
> {
  const wanted = checkFiles(files);
  if (!wanted) return { status: "invalid" };
  const ids = wanted.map(({ id }) => id);
  return tidyUp(actor, ids, async (client, { held, kept }) => {
    // A statement of its own after the locks, so that it knows whatever these have waited for.
    const uses = await selectUses(client, held);
    const known = new Map(wanted.map((it) => [it.id, it.usesState ?? null]));
    const going: string[] = [];
    for (const id of held) {
      const now = uses.get(id)!;
      if (now.state === null || now.state === known.get(id)) going.push(id);
      else {
        kept.push({
          id,
          reason: known.get(id) === null ? "used" : "uses_changed",
          uses: now,
        });
      }
    }
    return {
      status: "ok" as const,
      deleted: going.length > 0 ? await trashLockedFiles(client, going) : [],
      kept,
    };
  });
}

export type DeletedVersions = { id: string; versions: number; size: number };

/**
 * Deletes the earlier released versions of files for good. `version` is the current one that the
 * actor has seen: it stays, like every later one and those that still wait for the virus scan.
 */
export async function deleteOldFileVersions(
  actor: Actor,
  files: { id: string; version: number }[],
): Promise<
  | { status: "ok"; deleted: DeletedVersions[]; kept: KeptFile[] }
  | { status: "invalid" }
> {
  const wanted = checkFiles(files);
  if (!wanted) return { status: "invalid" };
  const ids = wanted.map(({ id }) => id);
  return tidyUp(actor, ids, async (client, { held, kept }) => {
    const deleted: DeletedVersions[] = [];
    for (const { id, version } of wanted) {
      if (!held.includes(id)) continue;
      const { rows } = await client.query<Omit<DeletedVersions, "id">>(
        "SELECT versions, bytes::double precision AS size FROM app.delete_old_file_versions($1, $2)",
        [id, version],
      );
      deleted.push({ id, ...rows[0]! });
    }
    // At the end, one after the other: the sequence of the workspace locks.
    const changed = deleted.filter(({ versions }) => versions > 0);
    const { rows } = await client.query<{ id: string; version: number }>(
      "SELECT id, version FROM file WHERE id = ANY ($1::uuid[]) ORDER BY id",
      [changed.map(({ id }) => id)],
    );
    for (const { id, version } of rows) {
      await recordFileChange(client, { fileId: id, version });
    }
    return { status: "ok" as const, deleted, kept };
  });
}
