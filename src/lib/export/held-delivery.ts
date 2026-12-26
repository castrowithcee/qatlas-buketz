import type { Actor } from "@/lib/auth/actor";
import {
  openSnapshot,
  outsideSnapshot,
  type SnapshotLimit,
} from "@/lib/db/snapshot";
import {
  readHeldPermissions,
  stillHolds,
  type HeldPermissions,
} from "@/lib/permissions";
import { deliver, ExportEnded, type Delivery } from "./delivery";

/** Exports that hold a snapshot open at a time, over all processes. */
const SNAPSHOTS: SnapshotLimit = { key: "export", places: 3 };
/** Archives at a time, until their last file. They take hours, so they must not hold up the others. */
const ARCHIVES: SnapshotLimit = { key: "archive", places: 3 };
/** Between two looks at the rights while the download runs. */
const CHECK_MS = 1_000;
/** How long the files of an archive may take: enough for some hundred gigabytes. */
const FILES_MS = 12 * 60 * 60_000;

export type HeldDelivery =
  | { status: "ok"; fileName: string; chunks: Delivery }
  /** own: another export of the account is running, otherwise too many of others. */
  | { status: "busy"; own: boolean }
  | { status: "not_found" };

export type HeldContext = {
  /** Throws unless the account still holds these rights and its credentials still count. */
  demand: (rights: HeldPermissions) => Promise<void>;
  /** The same for everything held at the start, at most once a second. */
  check: () => Promise<void>;
  /** Gives the snapshot up. What comes after it reads files. */
  documentDone: () => Promise<void>;
  /** Ends with the download. */
  signal: AbortSignal;
};

/**
 * A download from one state of the database. The rights are looked up outside that state again and
 * again, and it breaks off as soon as one of them has ended. begin reads within the state and gives
 * null when there is nothing to export.
 */
export async function heldDelivery<Head>(
  actor: Actor,
  workspaceId: string,
  {
    authenticated,
    signal,
    archive,
    needed = {},
    limits,
    readHeld = readHeldPermissions,
  }: {
    authenticated: () => Promise<boolean>;
    signal?: AbortSignal;
    /** Takes a place of the archives as well. */
    archive: boolean;
    /** Without these there is nothing to find. */
    needed?: HeldPermissions;
    /** Instead of the places for downloads. Whoever holds the first one is told as own. */
    limits?: SnapshotLimit[];
    /** The rights that must not end meanwhile. */
    readHeld?: typeof readHeldPermissions;
  },
  begin: () => Promise<Head | null>,
  build: (
    head: Head,
    context: HeldContext,
  ) => { fileName: string; source: AsyncGenerator<Buffer> },
): Promise<HeldDelivery> {
  if (!(await stillHolds(actor, workspaceId, needed))) {
    return { status: "not_found" };
  }
  const own: SnapshotLimit = {
    key: `export:account:${actor.accountId}`,
    places: 1,
  };
  const places = limits ?? [own, SNAPSHOTS, ...(archive ? [ARCHIVES] : [])];
  const opened = await openSnapshot(actor, places);
  if (opened.status === "busy") {
    return { status: "busy", own: opened.key === places[0]?.key };
  }
  const { run, leave, keep, close } = opened.snapshot;
  try {
    const start = await run(async () => {
      const head = await begin();
      return head && { head, held: await readHeld(actor, workspaceId) };
    });
    if (!start) {
      await close();
      return { status: "not_found" };
    }
    const { head, held } = start;

    const demand = (rights: HeldPermissions) =>
      outsideSnapshot(async () => {
        if (
          !(await authenticated()) ||
          !(await stillHolds(actor, workspaceId, rights))
        ) {
          throw new ExportEnded("access_lost");
        }
      });
    let left = false;
    let checkedAt = -Infinity;
    const check = async () => {
      const now = performance.now();
      if (now - checkedAt < CHECK_MS) return;
      await demand(held);
      if (left) await keep();
      checkedAt = now;
    };
    const ended = new AbortController();
    const documentDone = async () => {
      await leave([SNAPSHOTS.key]);
      left = true;
      chunks.allow(FILES_MS);
    };
    const { fileName, source } = build(head, {
      demand,
      check,
      documentDone,
      signal: ended.signal,
    });
    const chunks: Delivery = deliver(source, {
      run,
      check,
      free: () => {
        ended.abort();
        return close();
      },
      signal,
    });
    return { status: "ok", fileName, chunks };
  } catch (error) {
    await close();
    throw error;
  }
}
