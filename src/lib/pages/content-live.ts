import type { Actor } from "@/lib/auth/actor";
import { queryInTime, withActingAccount } from "@/lib/db";
import { convertMarkdown, type Target } from "./collab";
import type { PageCopy } from "./collab/copy";
import {
  insertChange,
  insertCheckpoint,
  selectRevision,
  selectSince,
} from "./content-sql";
import { findHidden } from "./content-titles";
import { checkEditable, lockEditable, lockHead } from "./content-write";
import { FORMAT_VERSION } from "./format/types";

/**
 * The content of a page that people have open, for the service `collab`. It keeps the current
 * revision in memory and gives out nothing but that. All page IDs are checked by the caller.
 */

/** What the actor may do with an open page. Null when the actor does not see it. */
export function checkLiveAccess(
  actor: Actor,
  pageId: string,
): Promise<"edit" | "view" | "newer_format" | null> {
  return withActingAccount(actor, async (client) => {
    const { status } = await checkEditable(client, pageId);
    if (status === "not_found") return null;
    const { rows } = await client.query<{ format: number }>(
      `SELECT s.format FROM page_head h
         JOIN page_state s ON s.page_id = h.page_id AND s.revision = h.state_revision
        WHERE h.page_id = $1`,
      [pageId],
    );
    // An editor would remove what it does not know.
    if (rows[0] && rows[0].format > FORMAT_VERSION) return "newer_format";
    return status === "ok" ? "edit" : "view";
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
            may_view AS "canView", may_edit AS "canEdit", may_history AS "canSeeHistory"
       FROM app.live_access($1::uuid[], $2::uuid[], $3::uuid[])`,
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
    selectRevision(client, pageId),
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
    selectSince(client, pageId, revision),
  );
}

export type StoreLiveResult =
  | {
      status: "stored";
      revision: number;
      /** Everything stored after the given revision, the change included. To be applied as one. */
      updates: Uint8Array[];
    }
  /** The change builds on something that is not stored (yet). */
  | { status: "incomplete" }
  | { status: "not_found" | "forbidden" }
  | { status: "invalid_change" | "page_too_large" }
  | { status: "unknown_target"; target: Target };

/**
 * Stores Yjs changes of an open page as its next revision, with the same locks as storeContent.
 * `copy` holds the page at `revision`. Afterwards it holds what is stored, but only with the result
 * "stored". After any other one, or an error, it must not be used again.
 */
export function storeLiveChange(
  actor: Actor,
  pageId: string,
  copy: Pick<PageCopy, "follow" | "join" | "state">,
  revision: number,
  changes: Uint8Array[],
): Promise<StoreLiveResult> {
  return withActingAccount(actor, async (client) => {
    const access = await lockEditable(client, pageId);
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
    const { change, newTargets } = joined;
    if (!change) {
      return { status: "stored", revision: head.revision, updates: missed };
    }
    const target = await findHidden(client, access.placeId, newTargets);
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
    };
  });
}
