import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { selectActive } from "@/lib/catalogs";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { bringPageValues } from "@/lib/fields/page-values";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { prepareRestore, type WrittenChange } from "./collab";
import {
  EMPTY_STATE,
  insertChange,
  selectRevision,
  type PageRow,
} from "./content-sql";
import {
  checkWritable,
  storeContent,
  type ContentRefusal,
  type PreparedChange,
} from "./content-write";
import { PAGE_FIELDS, UUID, selectPage, type Page } from "./read";
import { saveVersion } from "./version-save";
import { checkHistory, selectVersion, type StoredVersion } from "./versions";
import { finish, selectTitle, updateTitle } from "./write";

/**
 * Restoring a version is a change like any other: the way from the revision its author has read to
 * the version, joined with what others stored since. So open connections stay, and what others are
 * writing is not lost. Like a write it converts in front of the transaction.
 *
 * What the version points to comes back as it was, also where the actor does not see the object.
 * Somebody who saw it has put it there, and every reader sees its title only with the right to.
 */

export type PreparedRestoration = Pick<
  StoredVersion,
  "title" | "labels" | "customFields"
> & {
  change: PreparedChange;
};

export async function prepareRestoration(
  actor: Actor,
  pageId: string,
  number: number,
  revision: number,
): Promise<
  { status: "prepared"; restoration: PreparedRestoration } | ContentRefusal
> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const read = await withActingAccount(actor, async (client) => {
    const access = await checkRights(client, pageId);
    if (access.status !== "ok") return access;
    const version = await selectVersion(client, pageId, number);
    const stored = await selectRevision(client, pageId, revision);
    if (!version || !stored) return { status: "not_found" as const };
    if (revision > stored.current) {
      return { status: "unknown_revision" as const };
    }
    return stored.source && stored.isBase
      ? { status: "ok" as const, version, base: stored.source }
      : { status: "revision_expired" as const };
  });
  if (read.status !== "ok") return read;
  const { title, labels, customFields, source } = read.version;
  const result = await prepareRestore({ base: read.base, version: source });
  if (!result.ok) {
    if (result.error.code === "invalid_state") {
      throw new Error("The stored page cannot be read");
    }
    return { status: "refused", error: result.error };
  }
  const change: PreparedChange = {
    ...result,
    base: revision,
    newTargets: [],
    notes: [],
    omittedNotes: 0,
  };
  return {
    status: "prepared",
    restoration: { title, labels, customFields, change },
  };
}

/** Restoring needs both, the right to the history and the one to edit. */
async function checkRights(client: PoolClient, pageId: string) {
  const access = await checkHistory(client, pageId);
  return access.status === "ok" ? checkWritable(client, pageId) : access;
}

export type RestoreVersionResult =
  /** `merged`: blocks whose text both this and a newer change concerned. */
  { status: "restored"; page: Page; merged: string[] } | ContentRefusal;

/**
 * Stores a prepared restoration. What it replaces is a version of its own, unless it is one already.
 * Title and labels come back too, but a label that is not active any more only stays where the page
 * still has it: as with every other change nobody can choose it. If none can come back, the page keeps
 * those it has. With the values of fields it is the same for each, see bringPageValues.
 */
export function restorePageVersion(
  actor: Actor,
  pageId: string,
  { title, labels, customFields, change }: PreparedRestoration,
): Promise<RestoreVersionResult> {
  return withSharedTransaction(actor, async (client) => {
    // Stronger than what storeContent takes, because the title changes. Taking it later could end
    // in a deadlock with another restoration.
    await client.query("SELECT 1 FROM page WHERE id = $1 FOR UPDATE", [pageId]);
    const access = await checkRights(client, pageId);
    if (access.status !== "ok") return access;
    const { workspaceId, placeId } = access;
    let isRetitled = false;

    const insert = async (
      _: PoolClient,
      __: Actor,
      page: PageRow,
      revision: number,
      { before, after, ...stored }: WrittenChange,
    ): Promise<number> => {
      const displaced = { revision, json: before };
      await saveVersion(client, page.id, displaced, "before_restore");
      const now = await selectTitle(client, page.id);
      const active = await selectActive(client, "labels", workspaceId, labels);
      let back = labels.filter(
        (id) => active.has(id) || now.labels.includes(id),
      );
      if (back.length === 0 && labels.length > 0) back = now.labels;
      const isRelabeled =
        back.length !== now.labels.length ||
        back.some((id) => !now.labels.includes(id));
      const values = await bringPageValues(
        client,
        { workspaceId, placeId, pageId: page.id },
        customFields,
        now.customFields,
      );
      isRetitled = title !== now.title || isRelabeled || values.length > 0;
      if (isRetitled) {
        await updateTitle(client, actor, page, {
          ...{ title, content: now.content },
          labels: isRelabeled ? back : undefined,
          values,
        });
      }
      const reached =
        stored.update.length > EMPTY_STATE.length
          ? await withoutMentions(client, () =>
              insertChange(client, actor, page, stored),
            )
          : revision;
      if (actor.tokenId !== undefined) {
        const result = { revision: reached, json: after };
        await saveVersion(client, page.id, result, "agent");
      }
      return reached;
    };
    const result = await storeContent(actor, pageId, change, insert);
    if (result.status !== "stored") return result;
    const page = isRetitled
      ? await finish(client, workspaceId, placeId, pageId)
      : ((await selectPage(client, pageId, PAGE_FIELDS)) as Page);
    return { status: "restored" as const, page, merged: result.merged };
  });
}
