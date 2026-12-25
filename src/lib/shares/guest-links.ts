import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { guestLinkPath } from "@/lib/auth/routes";
import { rewriteForGuests } from "@/lib/boards/content-follow";
import { GUEST_LIMITS } from "@/lib/boards/guest-rules";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  type AdministrationDenied,
  type ContentPlaceKind,
} from "@/lib/permissions";
import { lockPlace } from "@/lib/places";
import { takesGroups, type EndShareResult } from "./manage";
import { ownerDenied, UUID, withShare, type ManageRefusal } from "./shared";

/**
 * Links with which people without an account look at a single board or draw on it. Everything here
 * needs project.manage in the place of the board and a person, never a token. The database ends a
 * link when the board or its place goes into the trash and when the board goes to another place, and
 * nothing brings it back. What a guest does with a link is in src/lib/boards/guest.ts.
 */

export type GuestLink = {
  id: string;
  version: number;
  board: { id: string; name: string };
  /** Otherwise a guest only looks at the board, as in an archived place. */
  canDraw: boolean;
  /** Its guests have drawn as much as GUEST_LIMITS allows and only look from then on. Nothing takes that back. */
  isUsedUp: boolean;
  /** ISO 8601 in UTC. */
  expiresAt: string;
  /** It lets nobody in any more, unless it is extended within the next days. */
  isExpired: boolean;
  /** Calendar date in UTC. */
  createdOn: string;
};

const COLUMNS = `l.id, l.version, json_build_object('id', b.id, 'name', b.name) AS board,
  l.may_draw AS "canDraw", l.used_up AS "isUsedUp",
  to_char(l.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt",
  l.expires_at <= now() AS "isExpired",
  to_char(l.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "createdOn"`;

async function selectLinks(
  client: PoolClient,
  condition: string,
  id: string,
): Promise<GuestLink[]> {
  const { rows } = await client.query<GuestLink>(
    `SELECT ${COLUMNS} FROM board_guest_link l JOIN board b ON b.id = l.board_id
      WHERE ${condition} ORDER BY l.created_at, l.id`,
    [id],
  );
  return rows;
}

type ManagedBoard = { status: "ok"; placeId: string; workspaceId: string };

/** The board, if the actor may let guests in: a person who manages its place. */
async function selectManagedBoard(
  client: PoolClient,
  actor: Actor,
  boardId: string,
): Promise<ManagedBoard | ManageRefusal> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const { rows } = await client.query<
    Omit<ManagedBoard, "status"> & { kind: ContentPlaceKind }
  >(
    `SELECT b.place_id AS "placeId", b.workspace_id AS "workspaceId", pl.kind
       FROM board b JOIN place pl ON pl.id = b.place_id WHERE b.id = $1`,
    [boardId],
  );
  if (!rows[0]) return { status: "not_found" };
  const { kind, ...board } = rows[0];
  const manages =
    actor.tokenId === undefined &&
    (await clientHasPlacePermission(
      client,
      kind,
      board.placeId,
      "project.manage",
    ));
  return manages ? { status: "ok", ...board } : { status: "forbidden" };
}

/** Why there can be no link, null if there can. */
async function refusalOf(
  client: PoolClient,
  { placeId, workspaceId }: ManagedBoard,
): Promise<"personal_area" | "switched_off" | null> {
  if (!(await takesGroups(client, placeId))) return "personal_area";
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT board_guests AS allowed FROM workspace_setting WHERE workspace_id = $1",
    [workspaceId],
  );
  return rows[0]!.allowed ? null : "switched_off";
}

/** Whether a link may last until then. By the clock of the database, which checks it again. */
async function isPossibleEnd(
  client: PoolClient,
  expiresAt: Date,
): Promise<boolean> {
  if (Number.isNaN(expiresAt.getTime())) return false;
  const { rows } = await client.query<{ possible: boolean }>(
    `SELECT $1::timestamptz > now() AND $1::timestamptz <= now() + make_interval(days => $2) AS possible`,
    [expiresAt.toISOString(), GUEST_LIMITS.linkMaxDays],
  );
  return rows[0]!.possible;
}

/** The links to a board, the oldest first. */
export function listGuestLinks(
  actor: Actor,
  boardId: string,
): Promise<
  | {
      status: "ok";
      links: GuestLink[];
      /** Why there can be no other one. While guests are switched off those that exist rest. */
      refused: "personal_area" | "switched_off" | null;
    }
  | ManageRefusal
> {
  return withActingAccount(actor, async (client) => {
    const board = await selectManagedBoard(client, actor, boardId);
    if (board.status !== "ok") return board;
    return {
      status: "ok" as const,
      links: await selectLinks(client, "l.board_id = $1", boardId),
      refused: await refusalOf(client, board),
    };
  });
}

/** How many links to boards of the place let guests in. 0 for whoever does not manage it. */
export function countGuestLinks(actor: Actor, placeId: string) {
  if (!UUID.test(placeId)) return Promise.resolve(0);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM board_guest_link WHERE place_id = $1 AND expires_at > now()",
      [placeId],
    );
    return rows[0]!.count;
  });
}

export type CreateGuestLinkResult =
  | {
      status: "created";
      link: GuestLink;
      /** The address with the secret, without the host. Nobody can read it again. */
      path: string;
    }
  | {
      status:
        | "personal_area"
        | "switched_off"
        | "too_many_links"
        /** Not in the future, or later than GUEST_LIMITS allows. */
        | "invalid_expiry";
    }
  | ManageRefusal;

export function createGuestLink(
  actor: Actor,
  boardId: string,
  { canDraw = false, expiresAt }: { canDraw?: boolean; expiresAt?: Date } = {},
): Promise<CreateGuestLinkResult> {
  return withActingAccount<CreateGuestLinkResult>(actor, async (client) => {
    const before = await selectManagedBoard(client, actor, boardId);
    if (before.status !== "ok") return before;
    await lockPlace(client, before.placeId);
    await client.query("SELECT app.lock_places(ARRAY[$1::uuid])", [
      before.placeId,
    ]);
    await client.query("SELECT 1 FROM board WHERE id = $1 FOR SHARE", [
      boardId,
    ]);
    // Only now it stays where it is, and a revoked right is seen.
    const board = await selectManagedBoard(client, actor, boardId);
    if (board.status !== "ok") return board;
    const { placeId, workspaceId } = board;
    if (placeId !== before.placeId) return { status: "not_found" };
    const refused = await refusalOf(client, board);
    if (refused) return { status: refused };
    if (expiresAt && !(await isPossibleEnd(client, expiresAt))) {
      return { status: "invalid_expiry" };
    }
    const { rows } = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM board_guest_link WHERE board_id = $1 AND expires_at > now()",
      [boardId],
    );
    if (rows[0]!.count >= GUEST_LIMITS.linksPerBoard) {
      return { status: "too_many_links" };
    }
    const secret = randomBytes(32).toString("base64url");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO board_guest_link (workspace_id, place_id, board_id, secret_hash, may_draw, expires_at, created_by)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now() + make_interval(days => $7)), $8)
       RETURNING id`,
      [
        workspaceId,
        placeId,
        boardId,
        createHash("sha256").update(secret).digest("hex"),
        canDraw,
        expiresAt?.toISOString() ?? null,
        GUEST_LIMITS.linkDays,
        actor.accountId,
      ],
    );
    const { id } = inserted.rows[0]!;
    await rewriteForGuests(client, boardId);
    const [link] = await selectLinks(client, "l.id = $1", id);
    return { status: "created", link: link!, path: guestLinkPath(id, secret) };
  });
}

export type ChangeGuestLinkResult =
  | { status: "changed"; link: GuestLink }
  | { status: "not_found" | "invalid_expiry" }
  | VersionConflict;

/** What is not named stays. It counts at once, also for guests who are there. */
export function changeGuestLink(
  actor: Actor,
  linkId: string,
  input: { version: number; canDraw?: boolean; expiresAt?: Date },
): Promise<ChangeGuestLinkResult> {
  const { version, canDraw, expiresAt } = input;
  return withShare<ChangeGuestLinkResult>(
    "board_guest_link",
    actor,
    linkId,
    version,
    async (client) => {
      if (expiresAt && !(await isPossibleEnd(client, expiresAt))) {
        return { status: "invalid_expiry" };
      }
      const [before] = await selectLinks(client, "l.id = $1", linkId);
      await client.query(
        `UPDATE board_guest_link SET may_draw = COALESCE($2::boolean, may_draw),
                expires_at = COALESCE($3::timestamptz, expires_at) WHERE id = $1`,
        [linkId, canDraw ?? null, expiresAt?.toISOString() ?? null],
      );
      // It rested, and may let guests in again.
      if (before!.isExpired) await rewriteForGuests(client, before!.board.id);
      const [link] = await selectLinks(client, "l.id = $1", linkId);
      return { status: "changed", link: link! };
    },
  );
}

/** Ends the link for good, and with it every guest who came through it. Also for owners from their list. */
export function endGuestLink(
  actor: Actor,
  linkId: string,
  version: number,
): Promise<EndShareResult> {
  return withShare<EndShareResult>(
    "board_guest_link",
    actor,
    linkId,
    version,
    async (client) => {
      await client.query("DELETE FROM board_guest_link WHERE id = $1", [
        linkId,
      ]);
      return { status: "ended" };
    },
  );
}

export type ListedGuestLink = GuestLink & {
  place: { kind: "project" | "teamspace"; id: string; name: string };
};
export type GuestSettings = {
  /** Whether the workspace allows guests. While it does not, all links rest. */
  allowed: boolean;
  /** Of the settings of the workspace, for a change. */
  version: number;
  /** Those that have not expired, by place and board. */
  links: ListedGuestLink[];
};

/** Every link in the workspace that lets guests in, for its owners. */
export function getGuestSettings(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & GuestSettings) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const setting = await client.query<{ allowed: boolean; version: number }>(
      "SELECT board_guests AS allowed, version FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    const { rows } = await client.query<ListedGuestLink>(
      `SELECT ${COLUMNS},
              json_build_object('kind', pl.kind, 'id', pl.id, 'name', COALESCE(pr.name, ts.name)) AS place
         FROM board_guest_link l
         JOIN board b ON b.id = l.board_id
         JOIN place pl ON pl.id = l.place_id
         LEFT JOIN project pr ON pr.id = l.place_id
         LEFT JOIN teamspace ts ON ts.id = l.place_id
        WHERE l.workspace_id = $1 AND l.expires_at > now()
        ORDER BY lower(COALESCE(pr.name, ts.name)), l.place_id, b.name_key, b.id, l.created_at, l.id`,
      [workspaceId],
    );
    return { status: "ok" as const, ...setting.rows[0]!, links: rows };
  });
}

export type AllowGuestsResult =
  | { status: "changed" }
  /** Nothing changed. links is how many would let guests in again, to be passed on as confirmed. */
  | { status: "confirmation_required"; links: number }
  | VersionConflict
  | { status: AdministrationDenied };

/** Whether the workspace allows guests. Off, every link rests and every guest is out at once. */
export function allowGuests(
  actor: Actor,
  workspaceId: string,
  input: { allowed: boolean; version: number; confirmed: number | null },
): Promise<AllowGuestsResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await ownerDenied(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<AllowGuestsResult, { status: AdministrationDenied }>;
    }>("SELECT app.change_board_guests($1, $2, $3, $4) AS result", [
      workspaceId,
      input.allowed,
      input.version,
      input.confirmed,
    ]);
    return rows[0]!.result;
  });
}
