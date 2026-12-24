import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { prepareRestore, type Target } from "./collab";
import { EMPTY_STATE, selectRevision } from "./content-sql";
import {
  checkEditable,
  type ContentRefusal,
  type PreparedChange,
} from "./content-write";
import { UUID } from "./read";

/**
 * The way from a revision of the page to a content that comes as JSON of the block format. Every block
 * arrives as it is, which Markdown could not promise. newTargets are the objects that it points to:
 * the actor has to see them when it is stored.
 */
export async function prepareBlocks(
  actor: Actor,
  pageId: string,
  {
    revision,
    json,
    newTargets,
  }: { revision: number; json: string; newTargets: Target[] },
): Promise<{ status: "prepared"; prepared: PreparedChange } | ContentRefusal> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const base = await withActingAccount(actor, async (client) => {
    const access = await checkEditable(client, pageId);
    if (access.status !== "ok") return access;
    const stored = await selectRevision(client, pageId, revision);
    if (!stored) return { status: "not_found" as const };
    if (revision > stored.current) {
      return { status: "unknown_revision" as const };
    }
    return stored.source && stored.isBase
      ? { status: "ok" as const, source: stored.source }
      : { status: "revision_expired" as const };
  });
  if (base.status !== "ok") return base;
  const result = await prepareRestore({
    base: base.source,
    version: { json },
  });
  if (!result.ok) {
    if (result.error.code === "invalid_state") {
      throw new Error("The stored page cannot be read");
    }
    return { status: "refused", error: result.error };
  }
  const { change, plan, changes, converted } = result;
  const isChanged = change.update.length > EMPTY_STATE.length;
  return {
    status: "prepared",
    prepared: {
      base: revision,
      converted,
      change: isChanged ? change : null,
      plan,
      changes,
      newTargets,
      notes: [],
      omittedNotes: 0,
    },
  };
}
