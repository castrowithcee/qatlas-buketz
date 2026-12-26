import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { queryInTime, withActingAccount } from "@/lib/db";
import { convertMarkdown, type Target } from "./collab";
import type { PageCopy } from "./collab/copy";
import { isNamedIn } from "./collab/named-in";
import { keyOf } from "./collab/targets";
import {
  insertChange,
  insertCheckpoint,
  selectRevision,
  selectSince,
} from "./content-sql";
import { THROUGH_SHARE } from "@/lib/shares/editing";
import {
  IN_PLACE,
  lockHead,
  lockWritable,
  type Locked,
  type Reach,
} from "./content-write";
import { FORMAT_VERSION } from "./format/types";
import type { PageProtection } from "./rules";

/**
 * The content of a page that people have open, for the service `collab`. It keeps the current
 * revision in memory and gives out nothing but that. All page IDs are checked by the caller.
 *
 * Whoever sees the page in its place has it open, and whoever may edit it through a share. The
 * document names everything the page points to, so nobody who only reads through a share gets it.
 */

/** Runs read in the place, and where that shows nothing through a share that lets the actor edit. */
async function readOpen<T>(
  client: PoolClient,
  pageId: string,
  read: () => Promise<T | null>,
): Promise<T | null> {
  return (
    (await read()) ??
    THROUGH_SHARE.open(client, async () => {
      const { status } = await THROUGH_SHARE.check(client, pageId);
      return status === "ok" ? read() : null;
    })
  );
}

/** What the actor may do with an open page. Null when the actor does not see it. */
export function checkLiveAccess(
  actor: Actor,
  pageId: string,
): Promise<"edit" | "view" | "newer_format" | null> {
  return withActingAccount(actor, async (client) => {
    let { status } = await IN_PLACE.check(client, pageId);
    const seesPlace = status !== "not_found";
    if (status !== "ok") {
      ({ status } = await THROUGH_SHARE.open(client, () =>
        THROUGH_SHARE.check(client, pageId),
      ));
    }
    if (status !== "ok" && !seesPlace) return null;
    const page = await readOpen(client, pageId, async () => {
      const { rows } = await client.query<{
        format: number | null;
        isLocked: boolean;
      }>(
        `SELECT s.format, p.protection = 'locked' OR NOT app.may_change_page(p.id) AS "isLocked"
           FROM page p JOIN page_head h ON h.page_id = p.id
           LEFT JOIN page_state s ON s.page_id = h.page_id AND s.revision = h.state_revision
          WHERE p.id = $1`,
        [pageId],
      );
      return rows[0] ?? null;
    });
    if (!page) return null;
    const { format, isLocked } = page;
    // An editor would remove what it does not know.
    if (format !== null && format > FORMAT_VERSION) return "newer_format";
    return status === "ok" && !isLocked ? "edit" : "view";
  });
}

export type LiveConnection = {
  accountId: string;
  sessionId: string;
  pageId: string;
};
export type LiveAccess = {
  isSignedIn: boolean;
  /** Null when there is no such page any more. */
  workspaceId: string | null;
  canView: boolean;
  canEdit: boolean;
  /** Who worked when, and with that the names of who has the page open. */
  canSeeHistory: boolean;
  /**
   * Only of a page, null when it is gone. With `locked` nobody can edit, with `restricted` some, here also
   * because of a page above.
   */
  protection?: PageProtection | null;
};

/**
 * Whether sessions still count and what their accounts may do with the pages now, in the order
 * asked. One query for all of them. Fails when the database does not answer in time.
 */
export async function checkLiveConnections(
  connections: LiveConnection[],
): Promise<LiveAccess[]> {
  const { rows } = await queryInTime<LiveAccess>(
    `SELECT signed_in AS "isSignedIn", workspace_id AS "workspaceId",
            may_view AS "canView",
            may_edit AND protection IS DISTINCT FROM 'locked' AND NOT excluded AS "canEdit",
            may_history AS "canSeeHistory",
            CASE WHEN restricted AND (excluded OR protection <> 'locked') THEN 'restricted' ELSE protection END
              AS protection
       FROM ROWS FROM (app.live_access($1::uuid[], $2::uuid[], $3::uuid[]), app.live_page_protection($3::uuid[]),
                       app.live_page_restriction($2::uuid[], $3::uuid[]))
         AS live (signed_in, workspace_id, may_view, may_edit, may_history, protection, restricted, excluded)`,
    [
      connections.map(({ sessionId }) => sessionId),
      connections.map(({ accountId }) => accountId),
      connections.map(({ pageId }) => pageId),
    ],
  );
  return rows;
}

export type LiveAgentChange = {
  blocks: string[];
  tokenName: string;
  /** Of the person the agent acts for, null for a deleted account. */
  accountName: string | null;
};

/**
 * What each agent has changed in the revisions after `after` up to `upTo`. With names, which the
 * caller only passes on to who may see the history.
 */
export async function readLiveAgentChanges(
  pageId: string,
  after: number,
  upTo: number,
): Promise<LiveAgentChange[]> {
  const { rows } = await queryInTime<LiveAgentChange>(
    `SELECT blocks, token_name AS "tokenName", account_name AS "accountName"
       FROM app.live_agent_changes($1::uuid, $2::integer, $3::integer)`,
    [pageId, after, upTo],
  );
  return rows;
}

/** The current revision, to be applied as one. Null when the actor does not see the page. */
export async function readLiveContent(
  actor: Actor,
  pageId: string,
): Promise<{ revision: number; updates: Uint8Array[] } | null> {
  const stored = await withActingAccount(actor, (client) =>
    readOpen(client, pageId, () => selectRevision(client, pageId)),
  );
  if (!stored) return null;
  const { current: revision, source } = stored;
  if (!source) throw new Error("The stored page cannot be read");
  if ("updates" in source) return { revision, updates: source.updates };
  const { markdown } = source;
  return {
    revision,
    updates: [await convertMarkdown({ pageId, markdown })],
  };
}

/**
 * What was stored after a revision, to be applied as one: text that is gone again by now must not
 * reach anybody. Null when the actor does not see the page.
 */
export function readLiveChanges(
  actor: Actor,
  pageId: string,
  revision: number,
): Promise<{ current: number; updates: Uint8Array[] } | null> {
  return withActingAccount(actor, (client) =>
    readOpen(client, pageId, () => selectSince(client, pageId, revision)),
  );
}

export type StoreLiveResult =
  | {
      status: "stored";
      revision: number;
      /** Everything stored after the given revision, the change included. To be applied as one. */
      updates: Uint8Array[];
      /** What a change through a share took off the page. */
      takenOff?: Target[];
    }
  /** The change builds on something that is not stored (yet). */
  | { status: "incomplete" }
  | { status: "not_found" | "forbidden" | Locked["status"] }
  | { status: "invalid_change" | "page_too_large" }
  | { status: "unknown_target"; target: Target };

/**
 * Stores Yjs changes of an open page as its next revision, with the same locks as storeContent.
 * `copy` holds the page at `revision`. Afterwards it holds what is stored, but only with the result
 * "stored". After any other one, or an error, it must not be used again.
 *
 * `returnable` is what earlier changes of the same connection took off the page, by their results. It
 * may come back through a share unless somebody else has put it back meanwhile.
 */
export function storeLiveChange(
  actor: Actor,
  pageId: string,
  copy: Pick<PageCopy, "follow" | "join" | "state">,
  revision: number,
  changes: Uint8Array[],
  returnable: Target[] = [],
): Promise<StoreLiveResult> {
  const store = async (
    client: PoolClient,
    reach: Reach,
  ): Promise<StoreLiveResult> => {
    const access = await lockWritable(client, pageId, reach);
    if (access.status !== "ok") return { status: access.status };
    const head = await lockHead(client, pageId);
    let missed: Uint8Array[] = [];
    if (head.revision !== revision) {
      missed = (await selectSince(client, pageId, revision))!.updates;
      copy.follow(missed);
    }
    const markdown = head.stateRevision === null ? copy.state : null;
    const joined = copy.join(changes);
    if (joined.status !== "ok") return { status: joined.status };
    const { change, newTargets, goneTargets } = joined;
    if (!change) {
      return { status: "stored", revision: head.revision, updates: missed };
    }
    // Compared with the page as it is now, so nothing comes back either that others took off it.
    const isShared = reach === THROUGH_SHARE;
    const isNamed = isNamedIn(missed);
    const returning = new Set(
      isShared ? returnable.filter((it) => !isNamed(it)).map(keyOf) : [],
    );
    const target = await reach.findHidden(
      client,
      access.placeId,
      newTargets.filter((it) => !returning.has(keyOf(it))),
    );
    if (target) return { status: "unknown_target", target };
    const page = { id: head.id, workspaceId: access.workspaceId };
    // The Markdown of the page, which this change is based on.
    if (markdown) await insertCheckpoint(client, page, 0, markdown);
    return {
      status: "stored",
      // The state is large and only needed for a checkpoint.
      revision: await insertChange(client, actor, page, {
        ...change,
        get state() {
          return copy.state;
        },
      }),
      updates: [...missed, change.update],
      ...(isShared && { takenOff: goneTargets }),
    };
  };
  const isRefused = ({ status }: StoreLiveResult) =>
    status === "not_found" || status === "forbidden";
  return withActingAccount(actor, async (client) => {
    const inPlace = await store(client, IN_PLACE);
    if (!isRefused(inPlace)) return inPlace;
    const shared = await THROUGH_SHARE.open(client, () =>
      store(client, THROUGH_SHARE),
    );
    return isRefused(shared) ? inPlace : shared;
  });
}
