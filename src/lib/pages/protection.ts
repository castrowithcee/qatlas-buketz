import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { selectManagedPage, type ManageRefusal } from "@/lib/shares/shared";
import { checkEditable, type Locked } from "./content-write";
import { PAGE_FIELDS, PROTECTION, UUID, selectPage, type Page } from "./read";
import { PAGE_EDITORS_MAX, type PageProtection } from "./rules";
import { finish, lockTreeOf } from "./write";

/**
 * Protecting a page against changes, in two ways. A lock guards against mistakes and is no right: whoever
 * may edit in the place of the page sets and ends it, for everybody and for themselves. A share is not
 * enough for that. A restriction leaves the page to the people and groups on its list. The list gives
 * nobody the right to edit. Whoever manages the place sets it, and has to be on it as well to change the
 * page. A page that leaves one whose restriction covers its subpages takes that along as its own, and then
 * can have both. The database refuses what a protected page does not allow (app.check_page_unlocked,
 * app.check_page_editor), the operations ask checkWritable before.
 */

export type ProtectPageResult =
  { status: "changed"; page: Page } | { status: "not_found" | "forbidden" };

const changed = async (
  client: PoolClient,
  page: { workspaceId: string; placeId: string },
  pageId: string,
) => ({
  status: "changed" as const,
  page: await finish(client, page.workspaceId, page.placeId, pageId),
});

/**
 * Locks the page or ends that. Needs no version and counts none. What is set already stays without a
 * trace. `restricted`: only the editors do so while the page itself or one above is, and nobody locks a page
 * that is restricted itself.
 */
export function protectPage(
  actor: Actor,
  pageId: string,
  protection: Exclude<PageProtection, "restricted">,
): Promise<
  ProtectPageResult | { status: Extract<Locked["status"], "restricted"> }
> {
  if (!UUID.test(pageId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    // Like every change of a title, which relies on it.
    await lockTreeOf(client, pageId);
    const access = await checkEditable(client, pageId);
    if (access.status !== "ok") return access;
    const { rows } = await client.query<{ allowed: boolean }>(
      `SELECT (NOT restricted OR protection = 'locked') AND app.may_change_page(id) AS allowed
         FROM page WHERE id = $1`,
      [pageId],
    );
    if (!rows[0]?.allowed) return { status: "restricted" as const };
    const { rowCount } = await client.query(
      "UPDATE page SET protection = $2 WHERE id = $1 AND protection <> $2",
      [pageId, protection],
    );
    return rowCount
      ? changed(client, access, pageId)
      : {
          status: "changed" as const,
          page: (await selectPage(client, pageId, PAGE_FIELDS)) as Page,
        };
  });
}

export type PageEditor = {
  kind: "account" | "group";
  id: string;
  name: string;
};

export type PageProtectionState = {
  /** Of the page itself. Where it is locked and restricted, `locked` for its editors alone. */
  protection: PageProtection;
  /** Whether the actor may change the page now. */
  canChange: boolean;
  /** Null while only the right to edit counts. */
  restriction: {
    /** The page above whose list counts here. Null when the page has its own. */
    inheritedFrom: { id: string; title: string } | null;
    /** Whether it is for the pages below as well. */
    subpages: boolean;
    /**
     * Those on the list whom the actor sees in the place anyway, by name, and how many there are besides.
     * Null for a token that is limited to some places.
     */
    editors: PageEditor[] | null;
    hiddenEditors: number | null;
  } | null;
};

/** How the page is protected, for whoever sees it in its place. Null for anybody else. */
export function getPageProtection(
  actor: Actor,
  pageId: string,
): Promise<PageProtectionState | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      protection: PageProtection;
      canChange: boolean;
      source: { id: string; title: string } | null;
      subpages: boolean | null;
      seen: { accounts: string[]; groups: string[]; hidden: number } | null;
    }>(
      // The page that restricts it lies in the same place, so the actor sees it too.
      `SELECT ${PROTECTION} AS protection,
              p.protection <> 'locked' AND app.may_change_page(p.id)
                AND (app.has_place_permission(p.place_id, 'project.edit')
                  OR p.id IN (SELECT app.shared_pages('project.edit'))) AS "canChange",
              CASE WHEN r.id IS NOT NULL THEN json_build_object('id', r.id, 'title', r.title) END AS source,
              r.restricted_subpages AS subpages,
              (SELECT row_to_json(s) FROM app.page_editors_seen(p.id) s) AS seen
         FROM page p LEFT JOIN page r ON r.id = app.restricting_page(p.id)
        WHERE p.id = $1`,
      [pageId],
    );
    const [page] = rows;
    if (!page) return null;
    const { source, seen, protection, canChange } = page;
    return {
      protection,
      canChange,
      restriction: source && {
        inheritedFrom:
          source.id === pageId.toLowerCase()
            ? null
            : { id: source.id, title: source.title },
        subpages: page.subpages!,
        editors:
          seen && (await selectNames(client, seen.accounts, seen.groups)),
        hiddenEditors: seen && seen.hidden,
      },
    };
  });
}

async function selectNames(
  client: PoolClient,
  accounts: string[],
  groups: string[],
): Promise<PageEditor[]> {
  const { rows } = await client.query<PageEditor>(
    `SELECT e.kind, e.id, e.name FROM (
       SELECT 'account' AS kind, u.id, u.name FROM auth_user u WHERE u.id = ANY ($1::uuid[])
       UNION ALL
       SELECT 'group', g.id, g.name FROM account_group g WHERE g.id = ANY ($2::uuid[])) e
      ORDER BY e.kind, lower(e.name), e.id`,
    [accounts, groups],
  );
  return rows;
}

/**
 * Whom the actor can put on the list: the people and groups that may edit in the place or through a share
 * of the page, as far as the actor sees them. Needs what setting the list needs.
 */
export function listPageEditorCandidates(
  actor: Actor,
  pageId: string,
): Promise<{ status: "ok"; candidates: PageEditor[] } | ManageRefusal> {
  return withActingAccount(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    const { rows } = await client.query<{
      accounts: string[];
      groups: string[];
    }>(
      `SELECT COALESCE(array_agg(user_id) FILTER (WHERE user_id IS NOT NULL), '{}') AS accounts,
              COALESCE(array_agg(group_id) FILTER (WHERE group_id IS NOT NULL), '{}') AS groups
         FROM app.page_editor_candidates($1)`,
      [pageId],
    );
    const { accounts, groups } = rows[0]!;
    return {
      status: "ok" as const,
      candidates: await selectNames(client, accounts, groups),
    };
  });
}

export type RestrictPageResult =
  | ProtectPageResult
  /**
   * One of those named is not among listPageEditorCandidates. Nothing was changed, and it is not told
   * which one or why: the actor may not know of it.
   */
  | { status: "unknown_editor" }
  | { status: "too_many" };

/**
 * Leaves the page to these people and groups, or changes the list to them. Those of whom the actor only
 * knows the number stay on it. The list may be empty, then nobody changes the page. Needs project.manage in
 * the place and a person, never a token, like sharing. Ends a lock.
 */
export function restrictPage(
  actor: Actor,
  pageId: string,
  input: { accounts: string[]; groups: string[]; subpages: boolean },
): Promise<RestrictPageResult> {
  const { accounts, groups, subpages } = input;
  return withActingAccount<RestrictPageResult>(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    if (accounts.length + groups.length > PAGE_EDITORS_MAX) {
      return { status: "too_many" };
    }
    if (![...accounts, ...groups].every((id) => UUID.test(id))) {
      return { status: "unknown_editor" };
    }
    // Takes the locks and checks all of it again behind them.
    const { rows } = await client.query<{ done: boolean }>(
      "SELECT app.restrict_page($1, $2, $3::uuid[], $4::uuid[]) AS done",
      [pageId, subpages, accounts, groups],
    );
    return rows[0]!.done
      ? changed(client, page, pageId)
      : { status: "unknown_editor" };
  });
}

/**
 * Ends the restriction of the page with its list and a lock beside it, not that of a page above. Needs what
 * setting it needs.
 */
export function unrestrictPage(
  actor: Actor,
  pageId: string,
): Promise<ProtectPageResult> {
  return withActingAccount<ProtectPageResult>(actor, async (client) => {
    const page = await selectManagedPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    await client.query("SELECT app.unrestrict_page($1)", [pageId]);
    return changed(client, page, pageId);
  });
}
