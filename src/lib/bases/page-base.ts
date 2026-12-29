import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import { WITHIN_MANAGER_SQL } from "@/lib/groups";
import {
  checkEditable,
  checkWritable,
  type Access,
  type Locked,
} from "@/lib/pages/content-write";
import { clientHasWorkspacePermission } from "@/lib/permissions";
import { ASSIGNABLE_SQL, EXTERNAL_SQL } from "@/lib/places";
import { listPageShares } from "@/lib/shares/manage";
import type { PageShare } from "@/lib/shares/shared";
import { createBase, type Base } from "./index";
import { createOwnBase } from "./own";
import { UUID } from "./shared";
import { createBaseTable } from "./tables";

/**
 * A new base for a page. It takes over who has a role in the place of the page, with the same role,
 * and is a place of its own from then on. For a page in a personal area, or in a project there, it lies
 * in the personal area of the actor. Needs the right to edit the page, that to create such a base, and a
 * person, never a token. Whoever creates it confirms by `seen` whom it takes over.
 */

const FIRST_TABLE = "Tabelle 1";

type Creatable =
  | (Extract<Access, { status: "ok" }> & { isPrivate: boolean })
  | Exclude<Access, { status: "ok" }>
  | Locked;

/**
 * Whether the actor may create a base for the page, and where that lies. Not for a locked one: it could not
 * show the base.
 */
async function checkPage(
  client: PoolClient,
  actor: Actor,
  pageId: string,
  check: typeof checkWritable = checkWritable,
): Promise<Creatable> {
  if (actor.tokenId !== undefined) return { status: "forbidden" };
  const page = await check(client, pageId);
  if (page.status !== "ok") return page;
  const { rows } = await client.query<{ private: boolean }>(
    `SELECT kind = 'personal' OR area_id IS NOT NULL AS private FROM place WHERE id = $1`,
    [page.placeId],
  );
  const isPrivate = rows[0]!.private;
  const isAllowed = await clientHasWorkspacePermission(
    client,
    page.workspaceId,
    isPrivate ? "personal.use" : "bases.create",
  );
  return isAllowed ? { ...page, isPrivate } : { status: "forbidden" };
}

/** Also for a locked page, which can be unlocked while somebody has it open. */
export const canCreatePageBase = async (actor: Actor, pageId: string) =>
  UUID.test(pageId) &&
  (
    await withActingAccount(actor, (client) =>
      checkPage(client, actor, pageId, checkEditable),
    )
  ).status === "ok";

export type PageBaseReader = {
  kind: "user" | "group";
  id: string;
  name: string;
  roleName: string;
  /** Guest of the workspace. Never a group. */
  external: boolean;
  /** Only of a group. */
  members?: { count: number; externalCount: number };
  /**
   * Of the group that is responsible for the place: whether its leads manage the base as well. That
   * takes somebody of the group to create it.
   */
  leadsManage?: boolean;
};
export type LeftOutReader = {
  /** An address for an invitation that nobody has accepted yet. */
  name: string;
  /** role: nobody can give it in the new base. account: locked. share: sees the page, not its place. */
  reason: "role" | "account" | "share";
};
export type PageBaseReaders = {
  /** Stands for who gets access and what they may do, to be confirmed as such. */
  seen: string;
  /** Whether the base lies in the personal area of the actor. */
  isPrivate: boolean;
  readers: PageBaseReader[];
  /** All who get access, each once and without the actor. */
  personCount: number;
  externalCount: number;
  leftOut: LeftOutReader[];
  /** Groups the page is shared with that the actor does not see. */
  hiddenCount: number;
};

type Role = {
  roleId: string;
  roleName: string;
  permissions: string[];
  givable: boolean;
};
type PersonRow = Role & {
  id: string;
  name: string;
  external: boolean;
  locked: boolean;
};
type GroupRow = Role & {
  id: string;
  name: string;
  responsible: boolean;
  leadsManage: boolean;
  members: { id: string; external: boolean; lead: boolean }[];
};

const ROLE_COLUMNS = `r.id AS "roleId", r.name AS "roleName",
       ARRAY(SELECT rp.permission FROM role_permission rp WHERE rp.role_id = r.id ORDER BY 1) AS permissions,
       (${ASSIGNABLE_SQL}) AND ${WITHIN_MANAGER_SQL} AS givable`;

/** Everybody but the actor, who manages the base, with a role of their own or through a group. */
async function selectReaders(client: PoolClient, placeId: string) {
  // The owner of a personal area has a role in it without a membership.
  const people = await client.query<PersonRow>(
    `SELECT u.id, u.name, ${EXTERNAL_SQL} AS external, u.locked_at IS NOT NULL AS locked, ${ROLE_COLUMNS}
       FROM place pl
      CROSS JOIN LATERAL (
        SELECT pm.user_id, pm.role_id FROM place_member pm WHERE pm.place_id = pl.id
        UNION ALL
        SELECT app.area_owner(pl.id), app.manager_role()) held
       JOIN workspace_member wm ON wm.workspace_id = pl.workspace_id AND wm.user_id = held.user_id
       JOIN auth_user u ON u.id = held.user_id
       JOIN role r ON r.id = held.role_id
      WHERE pl.id = $1 AND u.id <> app.acting_account() AND NOT u.is_agent
      ORDER BY lower(u.name), u.id`,
    [placeId],
  );
  const groups = await client.query<GroupRow>(
    `SELECT g.id, g.name, pg.responsible, ${ROLE_COLUMNS},
            pg.responsible AND EXISTS (
              SELECT 1 FROM account_group_member own
               WHERE own.group_id = g.id AND own.user_id = app.acting_account()) AS "leadsManage",
            (SELECT COALESCE(json_agg(json_build_object('id', gm.user_id, 'external', ${EXTERNAL_SQL}, 'lead', gm.lead)
                                      ORDER BY gm.user_id), '[]'::json)
               FROM account_group_member gm
               JOIN workspace_member wm ON wm.workspace_id = gm.workspace_id AND wm.user_id = gm.user_id
              WHERE gm.group_id = g.id) AS members
       FROM place pl
       JOIN place_group pg ON pg.place_id = pl.id
       JOIN account_group g ON g.id = pg.group_id
       JOIN role r ON r.id = pg.role_id
      WHERE pl.id = $1
      ORDER BY lower(g.name), g.id`,
    [placeId],
  );
  const given = {
    people: people.rows.filter(({ givable, locked }) => givable && !locked),
    groups: groups.rows.filter(({ givable }) => givable),
  };
  // All that decides on access. A name may change meanwhile.
  const told = JSON.stringify([
    placeId,
    given.people.map((it) => [it.id, it.roleId, it.permissions, it.external]),
    given.groups.map((it) => [
      it.id,
      it.roleId,
      it.permissions,
      it.leadsManage,
      it.members.map(({ id, external, lead }) => [id, external, lead]),
    ]),
  ]);
  return {
    people: people.rows,
    groups: groups.rows,
    given,
    seen: createHash("sha256").update(told).digest("base64url"),
  };
}
type Readers = Awaited<ReturnType<typeof selectReaders>>;

/** Whom the page is shared with, without a role in its place. The base is not shared with them. */
function leftOutShares(
  shares: PageShare[],
  { people, groups }: Readers,
  actor: Actor,
) {
  const names = new Map<string, string | null>();
  const inPlace = new Set([
    actor.accountId,
    ...[...people, ...groups].map(({ id }) => id),
    ...groups.flatMap(({ members }) => members.map(({ id }) => id)),
  ]);
  for (const { holder } of shares) {
    if (holder.kind === "invitation") names.set(holder.email, holder.email);
    else if (!inPlace.has(holder.id)) names.set(holder.id, holder.name);
  }
  const all = [...names.values()];
  const named = all.filter((name) => name !== null);
  return { named, hiddenCount: all.length - named.length };
}

export type PreviewPageBaseResult =
  | ({ status: "ok" } & PageBaseReaders)
  | { status: "not_found" | "forbidden" | "restricted" | "locked" };

/** Who would get access to a new base for the page, and who not although they see the page. */
export async function previewPageBase(
  actor: Actor,
  pageId: string,
): Promise<PreviewPageBaseResult> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const page = await checkPage(client, actor, pageId);
    return page.status === "ok"
      ? {
          status: "ok" as const,
          isPrivate: page.isPrivate,
          ...(await selectReaders(client, page.placeId)),
        }
      : page;
  });
  if (found.status !== "ok") return found;
  const { people, groups, given, seen } = found;
  // Only who manages the place learns of them.
  const shares = await listPageShares(actor, pageId);
  const shared = leftOutShares(
    shares.status === "ok" ? shares.shares : [],
    found,
    actor,
  );
  const everybody = new Map<string, boolean>();
  for (const { id, external } of [
    ...given.people,
    ...given.groups.flatMap(({ members }) => members),
  ]) {
    if (id !== actor.accountId) everybody.set(id, external);
  }
  return {
    status: "ok",
    seen,
    isPrivate: found.isPrivate,
    readers: [
      ...given.groups.map(
        ({ id, name, roleName, members, responsible, leadsManage }) => ({
          kind: "group" as const,
          ...{ id, name, roleName, external: false },
          members: {
            count: members.length,
            externalCount: members.filter(({ external }) => external).length,
          },
          ...(responsible && { leadsManage }),
        }),
      ),
      ...given.people.map(({ id, name, roleName, external }) => ({
        kind: "user" as const,
        ...{ id, name, roleName, external },
      })),
    ],
    personCount: everybody.size,
    externalCount: [...everybody.values()].filter(Boolean).length,
    leftOut: [
      ...[...groups, ...people]
        .filter(({ givable }) => !givable)
        .map(({ name }) => ({ name, reason: "role" as const })),
      ...people
        .filter(({ givable, locked }) => givable && locked)
        .map(({ name }) => ({ name, reason: "account" as const })),
      ...shared.named.map((name) => ({ name, reason: "share" as const })),
    ],
    hiddenCount: shared.hiddenCount,
  };
}

export type CreatePageBaseResult =
  | { status: "created"; base: Base; tableId: string }
  /** readers_changed: somebody else would get access by now, or with other rights. Nothing was created. */
  | {
      status:
        | "not_found"
        | "forbidden"
        | "restricted"
        | "locked"
        | "invalid_name"
        | "readers_changed";
    };

/**
 * Creates the base with a first table, all or nothing. `seen` is that of the preview, null gives
 * nobody else access.
 */
export async function createPageBase(
  actor: Actor,
  pageId: string,
  input: { name: string; seen: string | null },
): Promise<CreatePageBaseResult> {
  if (!UUID.test(pageId)) return { status: "not_found" };
  return withSharedTransaction<CreatePageBaseResult>(actor, async (client) => {
    let page = await checkPage(client, actor, pageId);
    if (page.status !== "ok") return page;
    let given: Readers["given"] | null = null;
    if (input.seen !== null) {
      await client.query("SELECT app.lock_place_access($1)", [page.placeId]);
      // After the locks: what was revoked meanwhile is seen here.
      page = await checkPage(client, actor, pageId);
      if (page.status !== "ok") return page;
      const readers = await selectReaders(client, page.placeId);
      if (readers.seen !== input.seen) return { status: "readers_changed" };
      given = readers.given;
    }
    const create = page.isPrivate ? createOwnBase : createBase;
    const created = await create(actor, page.workspaceId, {
      name: input.name,
    });
    if (created.status !== "created") {
      return {
        status:
          created.status === "invalid_name" ? "invalid_name" : "forbidden",
      };
    }
    const { id, workspaceId } = created.base;
    if (given) await addReaders(client, { id, workspaceId }, given);
    const table = await createBaseTable(actor, id, { name: FIRST_TABLE });
    // Takes the base back.
    if (table.status !== "created") throw new Error(table.status);
    return { status: "created", base: created.base, tableId: table.table.id };
  });
}

/** The actor manages the base by now, so the policies judge each of these like any role given there. */
async function addReaders(
  client: PoolClient,
  base: { id: string; workspaceId: string },
  { people, groups }: Readers["given"],
): Promise<void> {
  const at = [base.id, base.workspaceId];
  await client.query(
    `INSERT INTO place_group (place_id, workspace_id, kind, group_id, role_id, responsible)
     SELECT $1::uuid, $2::uuid, 'base', g.group_id, g.role_id, g.group_id = ANY ($5::uuid[])
       FROM unnest($3::uuid[], $4::uuid[]) AS g (group_id, role_id) ORDER BY g.group_id`,
    [
      ...at,
      groups.map(({ id }) => id),
      groups.map(({ roleId }) => roleId),
      groups.filter(({ leadsManage }) => leadsManage).map(({ id }) => id),
    ],
  );
  await client.query(
    `INSERT INTO place_member (place_id, workspace_id, kind, user_id, role_id)
     SELECT $1::uuid, $2::uuid, 'base', m.user_id, m.role_id
       FROM unnest($3::uuid[], $4::uuid[]) AS m (user_id, role_id) ORDER BY m.user_id`,
    [...at, people.map(({ id }) => id), people.map(({ roleId }) => roleId)],
  );
}
