import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { checkEditable } from "./content-write";
import { PAGE_FIELDS, UUID, selectPage, type Page } from "./read";
import type { PageProtection } from "./rules";
import { finish, lockTreeOf } from "./write";

/**
 * Protecting a page against changes by mistake. It is no right: whoever may edit in the place of the
 * page sets and ends it, for everybody and for themselves. A share is not enough for that. Pages below
 * it keep theirs. The database refuses what a protected page does not allow (app.check_page_unlocked),
 * the operations ask checkWritable before.
 */

export type ProtectPageResult =
  { status: "changed"; page: Page } | { status: "not_found" | "forbidden" };

/** Needs no version and counts none. What is set already stays without a trace. */
export function protectPage(
  actor: Actor,
  pageId: string,
  protection: PageProtection,
): Promise<ProtectPageResult> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    // Like every change of a title, which relies on it.
    await lockTreeOf(client, pageId);
    const access = await checkEditable(client, pageId);
    if (access.status !== "ok") return access;
    const { rowCount } = await client.query(
      "UPDATE page SET protection = $2 WHERE id = $1 AND protection <> $2",
      [pageId, protection],
    );
    const { workspaceId, placeId } = access;
    return {
      status: "changed" as const,
      page: rowCount
        ? await finish(client, workspaceId, placeId, pageId)
        : ((await selectPage(client, pageId, PAGE_FIELDS)) as Page),
    };
  });
}
