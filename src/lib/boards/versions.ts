import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { instant, isNewActor } from "@/lib/tasks/sql";
import { boardActorSql, type BoardActor } from "./actors";
import { lookSql, selectRevision } from "./content-sql";
import { lockEditable, prepareWrite, type WriteInput } from "./content-write";
import {
  BoardDocument,
  compareElements,
  patchesBetween,
  type BoardComparison,
  type BoardElement,
  type BoardLook,
} from "./format";
import { UUID } from "./read";
import { normalizeBoardName, type BoardSaveReason } from "./rules";
import { elementsOf, saveVersion, type SavedElements } from "./version-save";
import {
  INVALID_NAME,
  selectSource,
  type BoardRefusal,
  type InvalidBoard,
} from "./write";

/**
 * The versions of a board for who may see the history of its place. Nobody changes one afterwards. Row
 * level security hides those that belong to the history of another place.
 */

export type BoardVersion = {
  /** Rises with every version. Not the version of the board. */
  number: number;
  /** Of the board. */
  boardName: string;
  reason: BoardSaveReason;
  /** Only of a version that somebody asked for. */
  name: string | null;
  /** Of the content. */
  revision: number;
  /** Everybody with a change since the version before, in the order they began. */
  actors: BoardActor[];
  createdAt: string;
};
export const VERSION_COLUMNS = `v.number, v.board_name AS "boardName", v.reason, v.name, v.revision,
  (SELECT COALESCE(json_agg(${boardActorSql("a")} ORDER BY a.position), '[]'::json)
     FROM board_version_actor a WHERE a.board_id = v.board_id AND a.number = v.number
      AND ${isNewActor("board_version_actor", "board_id")}) AS actors,
  ${instant("v.created_at")} AS "createdAt"`;

/** No board that the actor sees or no such version, or no right to the history. */
export type VersionRefusal =
  { status: "not_found" } | { status: "history_hidden" };

export async function checkHistory(
  client: PoolClient,
  boardId: string,
): Promise<{ status: "ok" } | VersionRefusal> {
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT app.has_place_permission(place_id, 'project.history') AS allowed FROM board WHERE id = $1",
    [boardId],
  );
  if (!rows[0]) return { status: "not_found" };
  return rows[0].allowed ? { status: "ok" } : { status: "history_hidden" };
}

/** The versions of a board, oldest first or backwards. after is the number of a version. */
export function listBoardVersions(
  actor: Actor,
  boardId: string,
  input: { descending: boolean; limit: number; after: number | null },
): Promise<
  | {
      status: "ok";
      items: BoardVersion[];
      next: number | null;
      /** Whether some of the history belongs to another place, where the actor may not see it. */
      hidden: boolean;
    }
  | VersionRefusal
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, boardId);
    if (access.status !== "ok") return access;
    const [compare, direction] = input.descending
      ? ["<", "DESC"]
      : [">", "ASC"];
    const { rows } = await client.query<BoardVersion>(
      `SELECT ${VERSION_COLUMNS} FROM board_version v
        WHERE v.board_id = $1 AND ($2::integer IS NULL OR v.number ${compare} $2)
        ORDER BY v.number ${direction}
        LIMIT $3`,
      [boardId, input.after, input.limit + 1],
    );
    const items = rows.slice(0, input.limit);
    const hides = await client.query<{ hidden: boolean }>(
      "SELECT app.hides_board_past($1) AS hidden",
      [boardId],
    );
    return {
      status: "ok" as const,
      items,
      next: rows.length > input.limit ? items.at(-1)!.number : null,
      hidden: hides.rows[0]!.hidden,
    };
  });
}

export type StoredVersion = {
  number: number;
  name: string;
  look: BoardLook;
  revision: number;
  /** As they were stored, not as they are shown. */
  elements: BoardElement[];
};

/** Null if the board has no such version or the actor may not see the history. */
export async function selectVersion(
  client: PoolClient,
  boardId: string,
  number: number,
): Promise<StoredVersion | null> {
  const { rows } = await client.query<StoredVersion>(
    `SELECT v.number, v.board_name AS name, ${lookSql("v")} AS look, v.revision, v.elements
       FROM board_version v WHERE v.board_id = $1 AND v.number = $2`,
    [boardId, number],
  );
  return rows[0] ?? null;
}

export type BoardVersionComparison = BoardComparison & {
  /** What differs of the board itself. */
  board: ("name" | keyof BoardLook)[];
};

/** What differs between two versions of a board, element by element. */
export async function compareBoardVersions(
  actor: Actor,
  boardId: string,
  from: number,
  to: number,
): Promise<
  { status: "ok"; comparison: BoardVersionComparison } | VersionRefusal
> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const access = await checkHistory(client, boardId);
    if (access.status !== "ok") return access;
    const before = await selectVersion(client, boardId, from);
    const after = await selectVersion(client, boardId, to);
    return before && after
      ? { ...access, before, after }
      : { status: "not_found" as const };
  });
  if (found.status !== "ok") return found;
  const { before, after } = found;
  const [old, now] = [before, after].map(({ name, look }) => ({
    name,
    ...look,
  })) as [{ name: string } & BoardLook, { name: string } & BoardLook];
  const fields = Object.keys(old) as (keyof typeof old)[];
  return {
    status: "ok",
    comparison: {
      board: fields.filter((field) => old[field] !== now[field]),
      ...compareElements(before.elements, after.elements),
    },
  };
}

/** Saving and restoring need both, the right to the history and the one to edit. */
async function checkRights(client: PoolClient, boardId: string) {
  const access = await checkHistory(client, boardId);
  return access.status === "ok" ? selectSource(client, boardId) : access;
}

export type NamedVersion = { name: string; saved: SavedElements };

/** The current content for saveNamedBoardVersion. It belongs in front of a transaction. */
export async function prepareNamedBoardVersion(
  actor: Actor,
  boardId: string,
  input: string,
): Promise<
  | { status: "prepared"; version: NamedVersion }
  | VersionRefusal
  | BoardRefusal
  | InvalidBoard
> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const access = await checkRights(client, boardId);
    if (access.status !== "ok") return access;
    const stored = await selectRevision(client, boardId);
    return stored
      ? { status: "ok" as const, stored }
      : { status: "not_found" as const };
  });
  if (found.status !== "ok") return found;
  const name = normalizeBoardName(input);
  if (name === null) return INVALID_NAME;
  const { revision, updates } = found.stored;
  const saved = elementsOf(revision, BoardDocument.load(updates));
  return { status: "prepared", version: { name, saved } };
}

/** Saves a version on request, also when nothing has changed since the last one. */
export function saveNamedBoardVersion(
  actor: Actor,
  boardId: string,
  { name, saved }: NamedVersion,
): Promise<
  { status: "saved"; version: BoardVersion } | VersionRefusal | BoardRefusal
> {
  return withActingAccount(actor, async (client) => {
    const history = await checkHistory(client, boardId);
    if (history.status !== "ok") return history;
    const access = await lockEditable(client, boardId);
    if (access.status !== "ok") return access;
    const number = await saveVersion(client, boardId, saved, "requested", name);
    const { rows } = await client.query<BoardVersion>(
      `SELECT ${VERSION_COLUMNS} FROM board_version v WHERE v.board_id = $1 AND v.number = $2`,
      [boardId, number],
    );
    return { status: "saved" as const, version: rows[0]! };
  });
}

/**
 * Brings a version back as a change like any other: only what differs is written, so open boards
 * stay connected. What it replaces is a version of its own, unless it is one already. A file that
 * the version shows comes back as it was, also where the actor does not see it: somebody who saw it
 * has put it there, and every reader needs the right to it.
 */
export async function prepareBoardRestoration(
  actor: Actor,
  boardId: string,
  number: number,
  revision?: number,
) {
  if (!UUID.test(boardId)) return { status: "not_found" as const };
  const version = await withActingAccount(actor, async (client) => {
    const access = await checkRights(client, boardId);
    if (access.status !== "ok") return access;
    return (
      (await selectVersion(client, boardId, number)) ?? {
        status: "not_found" as const,
      }
    );
  });
  if ("status" in version) return version;
  const { name, look, elements } = version;
  const input: WriteInput<VersionRefusal> = {
    revision,
    displaces: "before_restore",
    checksFiles: false,
    isAllowed: async (client) => {
      const access = await checkHistory(client, boardId);
      return access.status === "ok" ? null : access;
    },
    make: ({ current, view }) => ({
      status: "made",
      patches: view.withOrder(patchesBetween(current.all(), elements)),
      details: { name, ...look },
    }),
  };
  return prepareWrite(actor, boardId, input);
}
