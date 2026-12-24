import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { withActingAccount } from "@/lib/db";
import { openPage, type Target } from "@/lib/pages/collab";
import { findHidden } from "@/lib/pages/content-titles";
import type { Access, Reach } from "@/lib/pages/content-write";
import { withoutSharedPages, withSharedPages } from "./access";
import { selectSharedTitles } from "./content";
import { isShared, selectSharedPlace } from "./page";
import { UUID } from "./shared";

/**
 * Editing a page through a share. Of what the content points to only that may be new which the actor
 * sees without the page: the files that a page shows are open to everybody it is shared with
 * (app.shared_files), so an ID alone must not bring one onto it. That holds for every change of the
 * content, against the page as it is when the change is stored. Only an open page may take back what
 * the same connection took off it (src/collab/taken-off.ts).
 */

async function check(client: PoolClient, pageId: string): Promise<Access> {
  const page = await selectSharedPlace(client, pageId);
  if (!page) return { status: "not_found" };
  const { canEdit, workspaceId, placeId } = page;
  return canEdit
    ? { status: "ok", workspaceId, placeId }
    : { status: "forbidden" };
}

/** Pages that are shared with the actor as well may be named. That opens them to nobody. */
async function findHiddenThroughShare(
  client: PoolClient,
  placeId: string,
  targets: Target[],
): Promise<Target | undefined> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT p.id FROM page p WHERE p.id = ANY ($1::uuid[]) AND ${isShared("p.id")}`,
    [
      targets
        .filter(({ kind, id }) => kind === "page" && UUID.test(id))
        .map(({ id }) => id),
    ],
  );
  const shared = new Set(rows.map(({ id }) => id));
  const others = targets.filter(
    ({ kind, id }) => kind !== "page" || !shared.has(id.toLowerCase()),
  );
  return withoutSharedPages(client, () => findHidden(client, placeId, others));
}

export const THROUGH_SHARE: Reach = {
  open: withSharedPages,
  check,
  findHidden: findHiddenThroughShare,
  async closed(actor, page, source) {
    const opened = await openPage(source);
    if (!opened.ok) throw new Error("The stored page cannot be read");
    const { titles } = await withActingAccount(actor, (client) =>
      selectSharedTitles(client, page, opened.targets),
    );
    return {
      visible: titles.map(({ kind, id }) => ({ kind, id })),
      instance: readAuthEnv().publicUrl.origin,
    };
  },
};
