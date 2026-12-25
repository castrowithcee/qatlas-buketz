import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { query, queryInTime } from "@/lib/db";
import { readPublic, writeAsGuest } from "@/lib/shares/public-access";
import type { LiveBoardContent } from "./content-live";
import {
  CHECKPOINT_BYTES,
  followSoon,
  reaches,
  rewriteSoon,
  saveSoon,
  updatesOf,
  type Position,
  type StoredUpdates,
} from "./content-sql";
import {
  BOARD_FORMAT,
  BoardDocument,
  BoardStateError,
  BoardCopy,
  type BoardLook,
  type GuestRules,
} from "./format";
import { GUEST_LIMITS, normalizeGuestName } from "./guest-rules";
import { isOwnAddress } from "./own-address";
import { UUID } from "./read";
import { elementsOf } from "./version-save";

/**
 * What somebody without an account does who has the link to a board, see src/lib/shares/guest-links.ts.
 * Everything here goes through functions of the database that take the session of the guest and check
 * it in full each time. Sessions and the secrets of links must not get into a log or an error.
 *
 * Null, "ended" and "not_found" are the one answer for a link or session that never was, is over or
 * rests, for a board that is gone and for what is not on it.
 */

const SECRET = /^[A-Za-z0-9_-]{43}$/;
/** The only form in which the database gets to know a session or a secret. */
export const hashOf = (secret: string): string =>
  createHash("sha256").update(secret).digest("hex");

export type JoinResult =
  | {
      status: "joined";
      /** The secret of the session, for the cookie of this link alone. */
      session: string;
      guest: GuestAccess;
    }
  | { status: "not_found" }
  | { status: "invalid_name" }
  /** The link has let in too many guests lately. Only who knows the secret learns that. */
  | { status: "busy" };

/** Exchanges the secret of a link for a session under this name. */
export async function joinBoard(
  linkId: string,
  secret: string,
  name: string,
): Promise<JoinResult> {
  if (!UUID.test(linkId) || !SECRET.test(secret)) {
    return { status: "not_found" };
  }
  // Before the link is looked up, so that it does not tell whether there is one.
  const known = normalizeGuestName(name);
  if (known === null) return { status: "invalid_name" };
  const session = randomBytes(32).toString("base64url");
  const status = await writeAsGuest(async (client) => {
    const { rows } = await client.query<{ status: "joined" | "busy" }>(
      "SELECT status FROM app.join_board_as_guest($1, $2, $3, $4, make_interval(hours => $5), $6, '1 hour')",
      [
        linkId,
        hashOf(secret),
        known,
        hashOf(session),
        GUEST_LIMITS.sessionHours,
        GUEST_LIMITS.sessionsPerHour,
      ],
    );
    return rows[0]?.status;
  });
  if (status !== "joined") return { status: status ?? "not_found" };
  const guest = await getGuest(session);
  return guest ? { status, session, guest } : { status: "not_found" };
}

/** Who a session belongs to and what it opens now. Only the name and canDraw are for others to know. */
export type GuestAccess = {
  /** Of the guest, the same as long as the session lasts. */
  id: string;
  linkId: string;
  boardId: string;
  workspaceId: string;
  /** What the guest is called. It never stands without saying that this is a guest. */
  name: string;
  canDraw: boolean;
  /** ISO 8601 in UTC. Nothing tells when it has come, so whoever holds a connection watches the time. */
  expiresAt: string;
};

const ACCESS = `SELECT guest_id AS id, link_id AS "linkId", board_id AS "boardId", workspace_id AS "workspaceId", name,
    may_draw AS "canDraw",
    to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "expiresAt"
  FROM app.live_board_guests($1::text[])`;
type AccessRow = { [Field in keyof GuestAccess]: GuestAccess[Field] | null };
const accessOf = (row: AccessRow) =>
  row.id === null ? null : (row as GuestAccess);

/** For a single request. */
export async function getGuest(session: string): Promise<GuestAccess | null> {
  if (!SECRET.test(session)) return null;
  const { rows } = await readPublic((client) =>
    client.query<AccessRow>(ACCESS, [[hashOf(session)]]),
  );
  return accessOf(rows[0]!);
}

/**
 * The same for many sessions, in the order asked, for whoever holds their connections. One query for
 * all of them. Fails when the database does not answer in time.
 */
export async function checkLiveGuests(
  sessions: string[],
): Promise<(GuestAccess | null)[]> {
  const { rows } = await queryInTime<AccessRow>(ACCESS, [sessions.map(hashOf)]);
  return rows.map(accessOf);
}

export type GuestBoard = LiveBoardContent & {
  name: string;
  look: BoardLook;
  canDraw: boolean;
};

/** What stands around the elements of the board, without them. */
export async function readGuestBoardFrame(
  session: string,
): Promise<Pick<GuestBoard, "name" | "look" | "canDraw"> | null> {
  if (!SECRET.test(session)) return null;
  const { rows } = await readPublic((client) =>
    client.query<Pick<GuestBoard, "name" | "look" | "canDraw">>(
      `SELECT ${FRAME} FROM app.read_board_as_guest($1)`,
      [hashOf(session)],
    ),
  );
  return rows[0] ?? null;
}

const FRAME = `name, json_build_object('background', background, 'gridSize', grid_size,
    'gridEnabled', grid_enabled) AS look, may_draw AS "canDraw"`;

async function selectBoard(
  client: PoolClient,
  session: string,
): Promise<GuestBoard | null> {
  const { rows } = await client.query<
    Omit<GuestBoard, "updates"> & StoredUpdates
  >(
    `SELECT ${FRAME}, revision, generation, state_revision AS "stateRevision", format,
            state, changes
       FROM app.read_board_as_guest($1)`,
    [hashOf(session)],
  );
  if (!rows[0]) return null;
  const { stateRevision, format, state, changes, ...board } = rows[0];
  const stored = { stateRevision, format, state, changes };
  const updates = updatesOf(board.revision, stored);
  if (!updates) throw new BoardStateError();
  return { ...board, updates };
}

/** The board with its current content, whose updates are to be applied as one. Throws a BoardStateError. */
export async function readGuestBoard(
  session: string,
): Promise<GuestBoard | null> {
  return SECRET.test(session)
    ? readPublic((client) => selectBoard(client, session))
    : null;
}

async function selectSince(
  client: PoolClient,
  session: string,
  since: Position,
): Promise<LiveBoardContent | null> {
  const { rows } = await client.query<LiveBoardContent>(
    "SELECT revision, generation, updates FROM app.read_board_changes_as_guest($1, $2)",
    [hashOf(session), since.revision],
  );
  const now = rows[0];
  if (!now || reaches(now, since)) return now ?? null;
  const board = await selectBoard(client, session);
  if (!board) return null;
  const { revision, generation, updates } = board;
  return { revision, generation, updates };
}

/** As readLiveBoardChanges. */
export const readGuestBoardChanges = (
  session: string,
  since: Position,
): Promise<LiveBoardContent | null> =>
  readPublic((client) => selectSince(client, session, since));

/** Of the board, under which client IDs of Yjs guests have drawn in its current document. For whoever holds the connections. */
export async function readGuestClients(
  boardId: string,
): Promise<{ client: number; guestId: string | null }[]> {
  const { rows } = await queryInTime<{
    client: number;
    guestId: string | null;
  }>(
    `SELECT client_id::double precision AS client, guest_id AS "guestId"
       FROM app.live_board_guest_clients($1::uuid)`,
    [boardId],
  );
  return rows;
}

/** Counts a change that no browser of the app sends. True when the session is over with that. */
export async function refuseGuest(session: string): Promise<boolean> {
  const { rows } = await writeAsGuest((client) =>
    client.query<{ ended: boolean }>(
      "SELECT app.refuse_board_guest($1, $2) AS ended",
      [hashOf(session), GUEST_LIMITS.refusals],
    ),
  );
  return rows[0]!.ended;
}

export type StoreGuestChangeResult =
  | {
      status: "stored";
      revision: number;
      /** Everything stored after the given revision, the change included. To be applied as one. */
      updates: Uint8Array[];
    }
  | { status: "ended" }
  /** The link is for looking only, the place is archived, or as much was drawn as one may. */
  | { status: "view_only" }
  /** As those of storeLiveBoardChange. */
  | { status: "incomplete" | "invalid_change" | "board_too_large" }
  | { status: "outdated_generation" }
  /** A file that is not on the board and that this session has neither uploaded for it nor removed from it. */
  | { status: "unknown_file"; file: string };

/**
 * Stores what a guest draws, as storeLiveBoardChange does for a member and with the same rules for
 * `copy`, unless that is still intact. `mayUse` tells which client IDs of Yjs are of this guest. Before the first change of a session the board is saved as a version. Once the end of the
 * link is confirmed to anybody, nothing is stored any more.
 */
export async function storeGuestBoardChange(
  session: string,
  copy: BoardCopy,
  at: Position,
  changes: Uint8Array[],
  mayUse: GuestRules["mayUse"],
): Promise<StoreGuestChangeResult> {
  const { publicUrl } = readAuthEnv();
  const joined = copy.joinAsGuest(changes, {
    mayUse,
    // The next member who changes the element would otherwise link to it in their own name.
    isRefused: (link) => isOwnAddress(link, publicUrl),
  });
  if (joined.status !== "ok") return { status: joined.status };
  const { change, clients } = joined;
  return writeAsGuest<StoreGuestChangeResult>(async (client) => {
    const board = await begin(client, session, change, change?.newFiles);
    if (!board) return { status: "ended" };
    if (!board.canDraw) return { status: "view_only" };
    if (board.unknownFile) {
      return { status: "unknown_file", file: board.unknownFile };
    }
    const { revision, generation, boardId } = board;
    if (generation !== at.generation) return { status: "outdated_generation" };
    const missed =
      revision === at.revision
        ? []
        : (await selectSince(client, session, at))!.updates;
    copy.follow(missed);
    if (!change) return { status: "stored", revision, updates: missed };
    const shown =
      missed.length > 0 ? copy.filesOf(change.ids) : change.newFiles;
    let gone = copy.withoutFiles(change.goneFiles);
    if (missed.length > 0 && shown.length + gone.length > 0) {
      const now = new BoardCopy((await selectBoard(client, session))!.updates);
      const added = now.withoutFiles(shown);
      if (added.some((file) => !change.newFiles.includes(file))) {
        const { unknownFile } = (await begin(client, session, change, added))!;
        if (unknownFile) return { status: "unknown_file", file: unknownFile };
      }
      // Not those that somebody else had removed first.
      const before = new Set(now.withoutFiles(gone));
      gone = gone.filter((file) => !before.has(file));
    }
    if (!board.isSaved) await saveBefore(client, session);
    const isDue =
      board.logBytes + change.update.length >
      Math.max(board.stateBytes, CHECKPOINT_BYTES);
    const stored = await client.query<{ revision: number }>(
      "SELECT app.draw_as_guest($1, $2, $3::text[], $4, $5, $6::bigint[], $7) AS revision",
      [
        hashOf(session),
        change.update,
        change.ids,
        BOARD_FORMAT,
        isDue ? copy.state() : null,
        clients,
        GUEST_LIMITS.clientIds,
      ],
    );
    if (shown.length > 0 || gone.length > 0) {
      await client.query(
        "SELECT app.note_files_of_guest($1, $2::uuid[], $3::uuid[])",
        [hashOf(session), shown, gone],
      );
    }
    // Guests who come later are not to read what was replaced today.
    await rewriteSoon(client, null, boardId);
    await followSoon(client, null, boardId);
    await saveSoon(client, null, boardId);
    return {
      status: "stored",
      revision: stored.rows[0]!.revision,
      updates: [...missed, change.update],
    };
  });
}

type Begun = Position & {
  boardId: string;
  canDraw: boolean;
  unknownFile: string | null;
  stateBytes: number;
  logBytes: number;
  isSaved: boolean;
};

/** Locks the board and tells whether the guest may store the change and put these files there. */
async function begin(
  client: PoolClient,
  session: string,
  change: { update: Uint8Array } | null,
  files: string[] = [],
): Promise<Begun | undefined> {
  const { rows } = await client.query<Begun>(
    `SELECT board_id AS "boardId", may_draw AS "canDraw", unknown_file AS "unknownFile", revision,
            generation, state_bytes AS "stateBytes", log_bytes::double precision AS "logBytes",
            is_saved AS "isSaved"
       FROM app.begin_drawing_as_guest($1, $2::uuid[], $3, $4, $5, $6)`,
    [
      hashOf(session),
      files,
      change?.update.length ?? 0,
      GUEST_LIMITS.sessionDrawnBytes,
      GUEST_LIMITS.linkDrawnBytes,
      GUEST_LIMITS.versionsPerHour,
    ],
  );
  return rows[0];
}

/** Read again, because the copy of the caller holds the change already. */
async function saveBefore(client: PoolClient, session: string): Promise<void> {
  const { revision, updates } = (await selectBoard(client, session))!;
  const { json } = elementsOf(revision, BoardDocument.load(updates));
  await client.query(
    "SELECT app.save_board_before_guest($1, $2, $3, $4::json)",
    [hashOf(session), revision, BOARD_FORMAT, json],
  );
}

const CLEAN_UP_BATCH = 500;

/**
 * Takes away sessions and links whose time is over, and of the images of guests the blocked ones and
 * those that nobody has ever used. For the worker.
 */
export async function cleanUpBoardGuests(): Promise<void> {
  let ended: number;
  do {
    const { rows } = await query<{ ended: number }>(
      "SELECT app.clean_up_board_guests($1) AS ended",
      [CLEAN_UP_BATCH],
    );
    ended = rows[0]!.ended;
  } while (ended > 0);
}
