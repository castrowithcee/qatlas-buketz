import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { requestMissingPreviews } from "@/lib/link-previews";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  mergeWrite,
  prepareWrite,
  type MergeResult,
  type PrepareInput,
  type PrepareResult,
  type Source,
  type Target,
  type WrittenChange,
} from "./collab";
import { keyOf, listLinkAddresses, listTargets } from "./collab/targets";
import {
  EMPTY_STATE,
  insertChange,
  insertCheckpoint,
  selectRevision,
  type PageRow,
} from "./content-sql";
import { findHidden } from "./content-titles";
import { FORMAT_VERSION } from "./format/types";
import { UUID, type PagePlace } from "./read";
import { checkContent } from "./rules";
import { saveVersion } from "./version-save";

/**
 * Writing the content of a page takes two steps. The first one converts, which can take seconds,
 * so it belongs in front of the transaction. The second one stores the result under a lock. Both
 * throw a ConversionError when there is no time for the conversion.
 */

type ErrorOf<R> =
  Extract<R, { ok: false }> extends { error: infer E } ? E : never;
type ConversionRefusal = Exclude<
  ErrorOf<PrepareResult> | ErrorOf<MergeResult>,
  { code: "invalid_state" | "invalid_base" }
>;

export type ContentRefusal =
  | { status: "invalid"; field: string; message: string }
  | { status: "too_large" }
  | { status: "not_found" | "forbidden" }
  | Locked
  /** The base is older than the day for which it is kept. */
  | { status: "revision_expired" }
  /** The page never had the base. */
  | { status: "unknown_revision" }
  /** The content points to it now, but the actor does not see it or it does not exist. */
  | { status: "unknown_target"; target: Target }
  | { status: "refused"; error: ConversionRefusal };

function refuse(
  error: ErrorOf<PrepareResult> | ErrorOf<MergeResult>,
): ContentRefusal {
  if (error.code === "invalid_state" || error.code === "invalid_base") {
    throw new Error("The stored page cannot be read");
  }
  return { status: "refused", error };
}

export function checkMarkdown(markdown: string): ContentRefusal | null {
  switch (checkContent(markdown)) {
    case "too_large":
      return { status: "too_large" };
    case "not_storable":
      return {
        status: "invalid",
        field: "content",
        message: "The content holds characters that cannot be stored.",
      };
    case "ok":
      return null;
  }
}

type Prepared = Extract<PrepareResult, { ok: true }>;
export type Access =
  | { status: "ok"; workspaceId: string; placeId: string }
  | { status: "not_found" | "forbidden" };

/** Whether the actor may edit the page, and where it lies. */
export async function checkEditable(
  client: PoolClient,
  pageId: string,
): Promise<Access> {
  const { rows } = await client.query<{
    workspaceId: string;
    placeId: string;
    kind: PagePlace["kind"];
  }>(
    `SELECT p.workspace_id AS "workspaceId", p.place_id AS "placeId", pl.kind
       FROM page p JOIN place pl ON pl.id = p.place_id WHERE p.id = $1`,
    [pageId],
  );
  if (!rows[0]) return { status: "not_found" };
  const { kind, ...page } = rows[0];
  return (await clientHasPlacePermission(
    client,
    kind,
    page.placeId,
    "project.edit",
  ))
    ? { status: "ok", ...page }
    : { status: "forbidden" };
}

/**
 * The page is protected against changes: restricted to others, or locked for everybody. Only who may edit
 * it otherwise learns of it this way.
 */
export type Locked = { status: "restricted" | "locked" };

/** Like `check`, and whether the page can be changed now. */
export async function checkWritable(
  client: PoolClient,
  pageId: string,
  reach = IN_PLACE,
): Promise<Access | Locked> {
  const access = await reach.check(client, pageId);
  if (access.status !== "ok") return access;
  const { rows } = await client.query<{
    mayChange: boolean;
    isLocked: boolean;
  }>(
    `SELECT app.may_change_page(id) AS "mayChange", protection = 'locked' AS "isLocked"
       FROM page WHERE id = $1`,
    [pageId],
  );
  if (!rows[0]) return { status: "not_found" };
  if (!rows[0].mayChange) return { status: "restricted" };
  return rows[0].isLocked ? { status: "locked" } : access;
}

/** How an actor reaches a page it writes: in its place, or through a share (src/lib/shares/editing.ts). */
export type Reach = {
  /** Runs fn with what this way shows and lets change. */
  open<T>(client: PoolClient, fn: () => Promise<T>): Promise<T>;
  check: typeof checkEditable;
  findHidden: typeof findHidden;
  /** Only where the actor is given less than the page: what `prepareWrite` has to know of that. */
  closed?(
    actor: Actor,
    page: { id: string; placeId: string },
    source: Source,
  ): Promise<PrepareInput["closed"]>;
};
export const IN_PLACE: Reach = {
  open: (_, fn) => fn(),
  check: checkEditable,
  findHidden,
};

export type PreparedChange = Pick<
  Prepared,
  "converted" | "change" | "plan" | "newTargets"
> &
  WriteReport & { base: number };

/** What a write did, without any content. */
export type WriteReport = Pick<Prepared, "changes" | "notes" | "omittedNotes">;

/**
 * Turns Markdown for the whole page or one section into a change of the revision its author has
 * read. An insertion relies only on the block it follows, so it is made for the current revision.
 */
export async function prepareContent(
  actor: Actor,
  pageId: string,
  input: { revision: number } & Pick<
    PrepareInput,
    "markdown" | "allowLoss" | "section" | "position"
  >,
  reach = IN_PLACE,
): Promise<{ status: "prepared"; prepared: PreparedChange } | ContentRefusal> {
  const { revision, ...change } = input;
  const refusal = checkMarkdown(change.markdown);
  if (refusal) return refusal;
  if (!UUID.test(pageId)) return { status: "not_found" };
  const read = async (client: PoolClient) => {
    const access = await checkWritable(client, pageId, reach);
    if (access.status !== "ok") return access;
    const stored = await selectRevision(client, pageId, revision);
    if (!stored) return { status: "not_found" as const };
    if (revision > stored.current) {
      return { status: "unknown_revision" as const };
    }
    if (!stored.source || !stored.isBase) {
      return { status: "revision_expired" as const };
    }
    const latest =
      change.position === undefined || revision === stored.current
        ? null
        : await selectRevision(client, pageId);
    if (latest && !latest.source) {
      return { status: "revision_expired" as const };
    }
    const { placeId } = access;
    return latest
      ? {
          status: "ok" as const,
          source: latest.source!,
          at: latest.current,
          placeId,
        }
      : { status: "ok" as const, source: stored.source, at: revision, placeId };
  };
  const base = await withActingAccount(actor, (client) =>
    reach.open(client, () => read(client)),
  );
  if (base.status !== "ok") return base;
  // An insertion leaves all that is there as it is.
  const closed =
    change.position === undefined
      ? await reach.closed?.(
          actor,
          { id: pageId, placeId: base.placeId },
          base.source,
        )
      : undefined;
  const result = await prepareWrite({ base: base.source, ...change, closed });
  if (!result.ok) return refuse(result.error);
  return { status: "prepared", prepared: { base: base.at, ...result } };
}

export type StoreContentResult =
  | {
      status: "stored";
      revision: number;
      /** Blocks whose text both this and a newer change concerned. */
      merged: string[];
    }
  | ContentRefusal;

/**
 * The locks of every change of the content: the row of the page, so that it keeps its place and
 * nobody moves it to where the actor may not edit, and then its head, which orders the changes. The
 * lock of the tree is not needed, nothing about the tree is read or changed. It would let all pages
 * of a workspace wait for each other. Who holds that lock waits at most for the row of the page, and
 * who holds this row never waits for the tree.
 */
export async function lockEditable(
  client: PoolClient,
  pageId: string,
  reach = IN_PLACE,
): Promise<Access> {
  // Locks nothing without the right to edit, which the next step answers.
  await client.query("SELECT 1 FROM page WHERE id = $1 FOR KEY SHARE", [
    pageId,
  ]);
  return reach.check(client, pageId);
}

/**
 * The same before a change that a locked page refuses. Setting the protection waits for the change, or
 * the change for that: a weaker lock on the row would let both pass.
 */
export async function lockWritable(
  client: PoolClient,
  pageId: string,
  reach = IN_PLACE,
): Promise<Access | Locked> {
  await client.query("SELECT 1 FROM page WHERE id = $1 FOR SHARE", [pageId]);
  return checkWritable(client, pageId, reach);
}

/** The second lock, only after the first one said that the actor may edit. */
export async function lockHead(
  client: PoolClient,
  pageId: string,
): Promise<{ id: string; revision: number; stateRevision: number | null }> {
  const { rows } = await client.query<{
    id: string;
    revision: number;
    stateRevision: number | null;
  }>(
    `SELECT page_id AS id, revision, state_revision AS "stateRevision"
       FROM page_head WHERE page_id = $1 FOR UPDATE`,
    [pageId],
  );
  return rows[0]!;
}

/**
 * Stores a prepared change as the next revision, joined with what others stored since its base.
 * `insert` is what happens under both locks to add the change, and returns the new revision.
 */
export function storeContent(
  actor: Actor,
  pageId: string,
  prepared: PreparedChange,
  insert = insertWrite,
  reach = IN_PLACE,
): Promise<StoreContentResult> {
  return withActingAccount(actor, (client) =>
    reach.open(client, () =>
      storePrepared(client, actor, pageId, prepared, insert, reach),
    ),
  );
}

/** The same within a transaction of the actor. */
export async function storePrepared(
  client: PoolClient,
  actor: Actor,
  pageId: string,
  { base, converted, change, plan, newTargets }: PreparedChange,
  insert = insertWrite,
  reach = IN_PLACE,
): Promise<StoreContentResult> {
  const access = await lockWritable(client, pageId, reach);
  if (access.status !== "ok") return access;
  const target = await reach.findHidden(client, access.placeId, newTargets);
  if (target) return { status: "unknown_target" as const, target };
  const { id, revision, stateRevision } = await lockHead(client, pageId);
  if (!change) return { status: "stored" as const, revision, merged: [] };
  const page = { id, workspaceId: access.workspaceId };
  let stored = change;
  let merged: string[] = [];
  if (revision !== base) {
    const current = await selectRevision(client, pageId);
    const others = await client.query<{ blocks: string[] }>(
      `SELECT ARRAY(SELECT DISTINCT unnest(blocks) FROM page_change
                     WHERE page_id = $1 AND revision > $2) AS blocks`,
      [pageId, base],
    );
    const result = await mergeWrite({
      current: current!.source!,
      plan: plan!,
      changedBlocks: others.rows[0]!.blocks,
    });
    if (!result.ok) return refuse(result.error);
    ({ change: stored, merged } = result);
    // What others took off the page since the base was not new there. Through a share it must not
    // come back: a file would be open again to everybody the page is shared with.
    if (reach !== IN_PLACE) {
      const added = await reach.findHidden(
        client,
        access.placeId,
        addedTargets(stored),
      );
      if (added) return { status: "unknown_target" as const, target: added };
    }
  } else if (stateRevision === null) {
    // The Markdown of the page, which this change is based on.
    await insertCheckpoint(client, page, base, converted!);
  }
  const next = await insert(client, actor, page, revision, stored);
  await requestNewPreviews(client, actor, page.workspaceId, stored);
  return { status: "stored" as const, revision: next, merged };
}

/**
 * Adds a whole write as the next revision after the given one. The step of an agent is a version of
 * its own: what others left without one is saved first, and then the result. Needs the lock of the
 * head and a checkpoint.
 */
async function insertWrite(
  client: PoolClient,
  actor: Actor,
  page: PageRow,
  revision: number,
  change: WrittenChange,
): Promise<number> {
  if (actor.tokenId === undefined) {
    return insertChange(client, actor, page, change);
  }
  const { before, after } = change;
  await saveVersion(
    client,
    page.id,
    { revision, json: before },
    "before_agent",
  );
  const next = await insertChange(client, actor, page, change);
  await saveVersion(client, page.id, { revision: next, json: after }, "agent");
  return next;
}

/** The content of a page that does not exist yet. */
export type NewContent = Pick<Prepared, "change" | "newTargets"> &
  WriteReport & {
    /** It was written elsewhere before, so nobody is told of the mentions in it. */
    isCopy?: boolean;
  };
export const NO_CONTENT: NewContent = {
  change: null,
  newTargets: [],
  changes: [],
  notes: [],
  omittedNotes: 0,
};

/** Turns Markdown into the content for a new page in the place. */
export async function prepareNewContent(
  actor: Actor,
  place: PagePlace,
  markdown: string,
): Promise<{ status: "prepared"; content: NewContent } | ContentRefusal> {
  if (markdown === "") return { status: "prepared", content: NO_CONTENT };
  const refusal = checkMarkdown(markdown);
  if (refusal) return refusal;
  const denied = await withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    return null;
  });
  if (denied) return denied;
  const base = { format: FORMAT_VERSION, updates: [EMPTY_STATE] };
  const result = await prepareWrite({ base, markdown });
  return result.ok
    ? { status: "prepared", content: result }
    : refuse(result.error);
}

/** The first content of a page that was added in this transaction. */
export async function insertFirstContent(
  client: PoolClient,
  actor: Actor,
  page: PageRow,
  change: WrittenChange | null,
): Promise<void> {
  await insertCheckpoint(client, page, 0, EMPTY_STATE);
  if (!change) return;
  await insertWrite(client, actor, page, 0, change);
  await requestNewPreviews(client, actor, page.workspaceId, change);
}

/** The objects that the page points to only since the change. */
function addedTargets({ before, after }: WrittenChange): Target[] {
  const targetsOf = (json: string) =>
    listTargets(JSON.parse(json).content ?? []);
  const known = new Set(targetsOf(before).map(keyOf));
  return targetsOf(after).filter((target) => !known.has(keyOf(target)));
}

/** For the addresses that the change adds. */
function requestNewPreviews(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
  { before, after }: WrittenChange,
) {
  const addressesOf = (json: string) =>
    listLinkAddresses(JSON.parse(json).content ?? []);
  const known = new Set(addressesOf(before));
  const added = addressesOf(after).filter((address) => !known.has(address));
  return requestMissingPreviews(client, actor, workspaceId, added);
}
