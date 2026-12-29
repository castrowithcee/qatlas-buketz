import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  checkWritable,
  prepareContent,
  storeContent,
  type ContentRefusal,
  type Locked,
  type PreparedChange,
  type StoreContentResult,
} from "@/lib/pages/content-write";
import { normalizePageTitle } from "@/lib/pages/rules";
import { saveVersion } from "@/lib/pages/version-save";
import {
  INVALID_TITLE,
  lockTreeOf,
  recordPage,
  selectTitle,
  updateTitle,
  type PageRefusal,
} from "@/lib/pages/write";
import { withSharedPages } from "./access";
import { THROUGH_SHARE } from "./editing";
import { getSharedPage, sharedTitleVersion, type SharedPage } from "./page";
import { UUID } from "./shared";

/** Changing title and content of a page through a share. Nothing else of the page can be changed. */

/** prepareContent for a shared page. A section is no part of it. */
export const prepareSharedContent = (
  actor: Actor,
  pageId: string,
  input: Omit<Parameters<typeof prepareContent>[2], "section">,
): Promise<{ status: "prepared"; prepared: PreparedChange } | ContentRefusal> =>
  prepareContent(actor, pageId, input, THROUGH_SHARE);

export const storeSharedContent = (
  actor: Actor,
  pageId: string,
  prepared: PreparedChange,
): Promise<StoreContentResult> =>
  storeContent(actor, pageId, prepared, undefined, THROUGH_SHARE);

export type ChangeSharedPageResult =
  | { status: "changed"; page: SharedPage }
  | { status: "not_found" | "forbidden" }
  | Locked
  | PageRefusal
  | VersionConflict;

/** Gives the page another title. `version` is that of a SharedPage. */
export async function changeSharedPage(
  actor: Actor,
  pageId: string,
  change: { version: number; title: string },
): Promise<ChangeSharedPageResult> {
  const title = normalizePageTitle(change.title);
  if (title === null) return INVALID_TITLE;
  if (!UUID.test(pageId)) return { status: "not_found" };
  const refusal = await withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      // In the order of every other change of a title.
      await lockTreeOf(client, pageId);
      const access = await checkWritable(client, pageId, THROUGH_SHARE);
      if (access.status !== "ok") return access;
      const { workspaceId, placeId } = access;
      await client.query("SELECT 1 FROM page WHERE id = $1 FOR UPDATE", [
        pageId,
      ]);
      const before = await selectTitle(client, pageId);
      const currentVersion = sharedTitleVersion(before.title);
      if (currentVersion !== change.version) {
        return { status: "version_conflict" as const, currentVersion };
      }
      if (title === before.title) return null;
      const isAgent = actor.tokenId !== undefined;
      if (isAgent) await saveVersion(client, pageId, null, "before_agent");
      await updateTitle(
        client,
        actor,
        { id: pageId, workspaceId },
        { title, content: before.content },
      );
      if (isAgent) await saveVersion(client, pageId, null, "agent");
      await recordPage(client, workspaceId, placeId, pageId);
      return null;
    }),
  );
  if (refusal) return refusal;
  const page = await getSharedPage(actor, pageId);
  return page ? { status: "changed", page } : { status: "not_found" };
}
