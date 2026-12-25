import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordBase, selectBase, type Base } from "./index";
import { BASE_EDITORS_MAX, type BaseProtection } from "./rules";
import { UUID } from "./shared";

/**
 * Protecting a base against changes, in the two ways of a page (src/lib/pages/protection.ts). A lock guards
 * against mistakes and is no right: whoever may edit in the base sets and ends it. A restriction leaves the
 * base to the people and groups on its list. The list gives nobody the right to edit. Whoever manages the
 * base sets it, and has to be on it as well to change the base. The database refuses what a protected base
 * does not allow (app.check_base_writable), and unlessProtected turns that into an answer.
 */

type ProtectRefusal = { status: "not_found" | "forbidden" };
export type ProtectBaseResult =
  { status: "changed"; base: Base } | ProtectRefusal;

async function changed(
  client: PoolClient,
  baseId: string,
  before: number,
): Promise<{ status: "changed"; base: Base }> {
  const base = (await selectBase(client, baseId))!;
  if (base.version !== before) await recordBase(client, base);
  return { status: "changed", base };
}

/** Locks the base or ends that. `restricted`: only those on its list do so, and nobody locks it meanwhile. */
export function protectBase(
  actor: Actor,
  baseId: string,
  protection: Exclude<BaseProtection, "restricted">,
): Promise<ProtectBaseResult | { status: "restricted" }> {
  if (!UUID.test(baseId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, "base", baseId, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const { rows } = await client.query<{
      version: number;
      restricted: boolean;
    }>("SELECT version, restricted FROM base WHERE id = $1 FOR NO KEY UPDATE", [
      baseId,
    ]);
    const { version, restricted } = rows[0]!;
    if (restricted) return { status: "restricted" as const };
    await client.query(
      "UPDATE base SET protection = $2 WHERE id = $1 AND protection <> $2",
      [baseId, protection],
    );
    return changed(client, baseId, version);
  });
}

export type BaseEditor = {
  kind: "account" | "group";
  id: string;
  name: string;
};

export type BaseProtectionState = {
  protection: BaseProtection;
  /** Whether the actor may change the entries now. */
  canChange: boolean;
  /** Null while only the right to edit counts. */
  restriction: {
    /**
     * Those on the list whom the actor sees in the base anyway, by name, and how many there are besides.
     * Null for a token that is limited to some places.
     */
    editors: BaseEditor[] | null;
    hiddenEditors: number | null;
  } | null;
};

/** How the base is protected, null when it does not exist for the actor. */
export function getBaseProtection(
  actor: Actor,
  baseId: string,
): Promise<BaseProtectionState | null> {
  if (!UUID.test(baseId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const base = await selectBase(client, baseId);
    if (!base) return null;
    const { protection, isOpen, archived } = base;
    const { rows } = await client.query<{
      accounts: string[];
      groups: string[];
      hidden: number;
    }>("SELECT accounts, groups, hidden FROM app.base_editors_seen($1)", [
      baseId,
    ]);
    const [seen] = rows;
    return {
      protection,
      canChange:
        isOpen &&
        !archived &&
        (await clientHasPlacePermission(
          client,
          "base",
          baseId,
          "project.edit",
        )),
      restriction:
        protection === "restricted"
          ? {
              editors: seen
                ? await selectNames(client, seen.accounts, seen.groups)
                : null,
              hiddenEditors: seen ? seen.hidden : null,
            }
          : null,
    };
  });
}

async function selectNames(
  client: PoolClient,
  accounts: string[],
  groups: string[],
): Promise<BaseEditor[]> {
  const { rows } = await client.query<BaseEditor>(
    `SELECT e.kind, e.id, e.name FROM (
       SELECT 'account' AS kind, u.id, u.name FROM auth_user u WHERE u.id = ANY ($1::uuid[])
       UNION ALL
       SELECT 'group', g.id, g.name FROM account_group g WHERE g.id = ANY ($2::uuid[])) e
      ORDER BY e.kind, lower(e.name), e.id`,
    [accounts, groups],
  );
  return rows;
}

/** Why the actor may not change the list, null when it may: with project.manage, and never with a token. */
async function refuseManaging(
  client: PoolClient,
  actor: Actor,
  baseId: string,
): Promise<ProtectRefusal | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!UUID.test(baseId) || !(await may("project.view"))) {
    return { status: "not_found" };
  }
  return actor.tokenId === undefined && (await may("project.manage"))
    ? null
    : { status: "forbidden" };
}

/** Whom the actor can put on the list: the people and groups that may edit in the base, as far as it sees them. */
export function listBaseEditorCandidates(
  actor: Actor,
  baseId: string,
): Promise<{ status: "ok"; candidates: BaseEditor[] } | ProtectRefusal> {
  return withActingAccount(actor, async (client) => {
    const refused = await refuseManaging(client, actor, baseId);
    if (refused) return refused;
    const { rows } = await client.query<{
      accounts: string[];
      groups: string[];
    }>(
      `SELECT COALESCE(array_agg(user_id) FILTER (WHERE user_id IS NOT NULL), '{}') AS accounts,
              COALESCE(array_agg(group_id) FILTER (WHERE group_id IS NOT NULL), '{}') AS groups
         FROM app.base_editor_candidates($1)`,
      [baseId],
    );
    const { accounts, groups } = rows[0]!;
    return {
      status: "ok" as const,
      candidates: await selectNames(client, accounts, groups),
    };
  });
}

const selectVersion = async (client: PoolClient, baseId: string) =>
  (
    await client.query<{ version: number }>(
      "SELECT version FROM base WHERE id = $1",
      [baseId],
    )
  ).rows[0]!.version;

export type RestrictBaseResult =
  | ProtectBaseResult
  /**
   * One of those named is not among listBaseEditorCandidates. Nothing was changed, and it is not told which
   * one or why: the actor may not know of it.
   */
  | { status: "unknown_editor" }
  | { status: "too_many" };

/**
 * Leaves the base to these people and groups, or changes the list to them. Those of whom the actor only knows
 * the number stay on it. The list may be empty, then nobody changes the base. Ends a lock.
 */
export function restrictBase(
  actor: Actor,
  baseId: string,
  { accounts, groups }: { accounts: string[]; groups: string[] },
): Promise<RestrictBaseResult> {
  return withActingAccount<RestrictBaseResult>(actor, async (client) => {
    const refused = await refuseManaging(client, actor, baseId);
    if (refused) return refused;
    if (accounts.length + groups.length > BASE_EDITORS_MAX) {
      return { status: "too_many" };
    }
    if (![...accounts, ...groups].every((id) => UUID.test(id))) {
      return { status: "unknown_editor" };
    }
    // Takes the locks and checks all of it again behind them.
    const { rows } = await client.query<{ done: boolean }>(
      "SELECT app.restrict_base($1, $2::uuid[], $3::uuid[]) AS done",
      [baseId, accounts, groups],
    );
    if (!rows[0]!.done) return { status: "unknown_editor" };
    const base = (await selectBase(client, baseId))!;
    await recordBase(client, base);
    return { status: "changed", base };
  });
}

/** Ends the restriction with its list. Needs what setting it needs. */
export function unrestrictBase(
  actor: Actor,
  baseId: string,
): Promise<ProtectBaseResult> {
  return withActingAccount<ProtectBaseResult>(actor, async (client) => {
    const refused = await refuseManaging(client, actor, baseId);
    if (refused) return refused;
    const before = await selectVersion(client, baseId);
    await client.query("SELECT app.unrestrict_base($1)", [baseId]);
    return changed(client, baseId, before);
  });
}
