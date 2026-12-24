import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { publicSharePath } from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  clientHasPlacePermission,
  clientWorkspaceAdministrationDenied,
  type AdministrationDenied,
} from "@/lib/permissions";
import { lockPlace } from "@/lib/places";
import { takesGroups, type EndShareResult } from "./manage";
import type { PublicMarks } from "./public-tree";
import {
  selectManagedPage,
  UUID,
  withShare,
  type ManageRefusal,
} from "./shared";

/**
 * Public shares: a page with everything below it, or a whole teamspace, for everybody who has the
 * link. Everything here needs project.manage in the place and a person, never a token. The database
 * ends a share when its page or place goes into the trash and when the page goes to another place,
 * and nothing brings it back. What the link opens is in public.ts.
 */

export type PublicTarget = { kind: "page" | "teamspace"; id: string };

export type PublicShare = {
  id: string;
  version: number;
  target: PublicTarget & { title: string };
  /** The address with the secret of the link, without the host. Only for those who manage the place. */
  path: string;
  searchable: boolean;
};

type ShareRow = Omit<PublicShare, "path"> & { token: string };

const COLUMNS = `s.id, s.version, s.searchable, s.token, json_build_object(
  'kind', CASE WHEN s.page_id IS NULL THEN 'teamspace' ELSE 'page' END,
  'id', COALESCE(s.page_id, s.place_id), 'title', COALESCE(p.title, t.name)) AS target`;
const TABLES = `public_share s
  LEFT JOIN page p ON p.id = s.page_id
  LEFT JOIN teamspace t ON t.id = s.teamspace_id`;

const toShare = <T extends ShareRow>({ token, ...share }: T) => ({
  ...share,
  path: publicSharePath(token),
});

/** The shares that the condition on `s` names, as far as the actor manages their place. */
async function selectPublicShares(
  client: PoolClient,
  condition: string,
  values: unknown[],
): Promise<PublicShare[]> {
  const { rows } = await client.query<ShareRow>(
    `SELECT ${COLUMNS} FROM ${TABLES} WHERE ${condition}`,
    values,
  );
  return rows.map(toShare);
}

type ManagedTarget = {
  status: "ok";
  /** Null for the whole teamspace. */
  pageId: string | null;
  placeId: string;
  workspaceId: string;
};

/** What is to be published, if the actor may do that: a person who manages the place. */
async function selectManagedTarget(
  client: PoolClient,
  actor: Actor,
  { kind, id }: PublicTarget,
): Promise<ManagedTarget | ManageRefusal> {
  if (kind === "page") {
    const page = await selectManagedPage(client, actor, id);
    return page.status === "ok" ? { ...page, pageId: page.id } : page;
  }
  if (!UUID.test(id)) return { status: "not_found" };
  const { rows } = await client.query<{
    placeId: string;
    workspaceId: string;
  }>(
    `SELECT id AS "placeId", workspace_id AS "workspaceId" FROM teamspace WHERE id = $1`,
    [id],
  );
  if (!rows[0]) return { status: "not_found" };
  const manages =
    actor.tokenId === undefined &&
    (await clientHasPlacePermission(client, "teamspace", id, "project.manage"));
  return manages
    ? { status: "ok", pageId: null, ...rows[0] }
    : { status: "forbidden" };
}

/** Why nothing can be published there, null if it can. */
async function refusalOf(
  client: PoolClient,
  { placeId, workspaceId }: ManagedTarget,
): Promise<{ status: "personal_area" | "switched_off" } | null> {
  if (!(await takesGroups(client, placeId))) return { status: "personal_area" };
  const { rows } = await client.query<{ allowed: boolean }>(
    "SELECT public_shares AS allowed FROM workspace_setting WHERE workspace_id = $1",
    [workspaceId],
  );
  return rows[0]!.allowed ? null : { status: "switched_off" };
}

export type GetPublicationResult =
  | {
      status: "ok";
      /** Its own one. It rests while the workspace allows none. */
      share: PublicShare | null;
      /** What makes it public besides: the nearest page above, or the teamspace. */
      inherited: PublicShare | null;
      /** Why it cannot be published. */
      refused: "personal_area" | "switched_off" | null;
    }
  | ManageRefusal;

export function getPublication(
  actor: Actor,
  target: PublicTarget,
): Promise<GetPublicationResult> {
  return withActingAccount(actor, async (client) => {
    const found = await selectManagedTarget(client, actor, target);
    if (found.status !== "ok") return found;
    const { pageId, placeId } = found;
    const [share = null] = await selectPublicShares(
      client,
      pageId ? "s.page_id = $1" : "s.teamspace_id = $1",
      [pageId ?? placeId],
    );
    let inherited: PublicShare | null = null;
    if (pageId) {
      const above = await client.query<{ id: string }>(
        `WITH RECURSIVE above (id, depth) AS (
           SELECT p.parent_id, 1 FROM page p WHERE p.id = $1
           UNION ALL
           SELECT p.parent_id, a.depth + 1 FROM above a JOIN page p ON p.id = a.id
         )
         SELECT s.id FROM public_share s LEFT JOIN above a ON a.id = s.page_id
          WHERE a.id IS NOT NULL OR s.teamspace_id = $2
          ORDER BY a.depth NULLS LAST LIMIT 1`,
        [pageId, placeId],
      );
      if (above.rows[0]) {
        [inherited = null] = await selectPublicShares(client, "s.id = $1", [
          above.rows[0].id,
        ]);
      }
    }
    return {
      status: "ok" as const,
      share,
      inherited,
      refused: (await refusalOf(client, found))?.status ?? null,
    };
  });
}

export type PreviewPublicationResult =
  | {
      status: "ok";
      /** With the page itself. */
      pages: number;
      /** That these pages show and that everybody could open. */
      files: number;
    }
  | { status: "personal_area" | "switched_off" }
  | ManageRefusal;

/** What everybody could read then. Changes nothing. */
export function previewPublication(
  actor: Actor,
  target: PublicTarget,
): Promise<PreviewPublicationResult> {
  return withActingAccount<PreviewPublicationResult>(actor, async (client) => {
    const found = await selectManagedTarget(client, actor, target);
    if (found.status !== "ok") return found;
    const refused = await refusalOf(client, found);
    if (refused) return refused;
    const { rows } = await client.query<{ pages: number; files: number }>(
      "SELECT pages, files FROM app.count_publication($1, $2)",
      [found.placeId, found.pageId],
    );
    return { status: "ok", ...rows[0]! };
  });
}

export type PublishResult =
  | { status: "published"; share: PublicShare }
  | { status: "already_public" | "personal_area" | "switched_off" }
  | ManageRefusal;

/** Every time with another link, also when the same page was public before. */
export function publish(
  actor: Actor,
  target: PublicTarget,
  { searchable = false }: { searchable?: boolean } = {},
): Promise<PublishResult> {
  return withActingAccount<PublishResult>(actor, async (client) => {
    const before = await selectManagedTarget(client, actor, target);
    if (before.status !== "ok") return before;
    await lockPlace(client, before.placeId);
    await client.query("SELECT app.lock_places(ARRAY[$1::uuid])", [
      before.placeId,
    ]);
    if (before.pageId) {
      await client.query("SELECT 1 FROM page WHERE id = $1 FOR SHARE", [
        before.pageId,
      ]);
    }
    // Only now it stays where it is, and a revoked right is seen.
    const found = await selectManagedTarget(client, actor, target);
    if (found.status !== "ok") return found;
    if (found.placeId !== before.placeId) return { status: "not_found" };
    const refused = await refusalOf(client, found);
    if (refused) return refused;
    const id = randomUUID();
    const inserted = await client.query(
      `INSERT INTO public_share (id, workspace_id, place_id, page_id, token, searchable, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [
        id,
        found.workspaceId,
        found.placeId,
        found.pageId,
        randomBytes(24).toString("base64url"),
        searchable,
        actor.accountId,
      ],
    );
    if (inserted.rowCount === 0) return { status: "already_public" };
    const [share] = await selectPublicShares(client, "s.id = $1", [id]);
    return { status: "published", share: share! };
  });
}

export type ChangePublicShareResult =
  | { status: "changed"; share: PublicShare }
  | { status: "not_found" }
  | VersionConflict;

/** Whether search engines may list the pages. */
export function changePublicShare(
  actor: Actor,
  shareId: string,
  { version, searchable }: { version: number; searchable: boolean },
): Promise<ChangePublicShareResult> {
  return withShare<ChangePublicShareResult>(
    "public_share",
    actor,
    shareId,
    version,
    async (client) => {
      await client.query(
        "UPDATE public_share SET searchable = $2 WHERE id = $1",
        [shareId, searchable],
      );
      const [share] = await selectPublicShares(client, "s.id = $1", [shareId]);
      return { status: "changed", share: share! };
    },
  );
}

/** The link opens nothing from then on, for good. Also for owners from their list. */
export function endPublicShare(
  actor: Actor,
  shareId: string,
  version: number,
): Promise<EndShareResult> {
  return withShare<EndShareResult>(
    "public_share",
    actor,
    shareId,
    version,
    async (client) => {
      await client.query("DELETE FROM public_share WHERE id = $1", [shareId]);
      return { status: "ended" };
    },
  );
}

export type ListedPublicShare = PublicShare & {
  place: { kind: "project" | "teamspace"; id: string; name: string };
  /** Calendar date in UTC. */
  createdOn: string;
};
export type PublicSettings = {
  /** Whether the workspace allows public shares. While it does not, all of them rest. */
  allowed: boolean;
  /** Of the settings of the workspace, for a change. */
  version: number;
  /** By place and title. */
  shares: ListedPublicShare[];
};

/** Like every administration of the workspace with a confirmed TOTP, here for owners alone. */
async function deniedFor(
  client: PoolClient,
  actor: Actor,
  workspaceId: string,
): Promise<AdministrationDenied | null> {
  const denied = await clientWorkspaceAdministrationDenied(
    client,
    actor,
    workspaceId,
    "places.manage",
  );
  return denied ?? (actor.tokenId === undefined ? null : "forbidden");
}

/** Everything in the workspace that is public, for its owners. */
export function getPublicSettings(
  actor: Actor,
  workspaceId: string,
): Promise<
  ({ status: "ok" } & PublicSettings) | { status: AdministrationDenied }
> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const setting = await client.query<{ allowed: boolean; version: number }>(
      "SELECT public_shares AS allowed, version FROM workspace_setting WHERE workspace_id = $1",
      [workspaceId],
    );
    const { rows } = await client.query<
      Omit<ListedPublicShare, "path"> & { token: string }
    >(
      `SELECT ${COLUMNS},
              json_build_object('kind', pl.kind, 'id', pl.id, 'name', COALESCE(pr.name, ts.name)) AS place,
              to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "createdOn"
         FROM ${TABLES}
         JOIN place pl ON pl.id = s.place_id
         LEFT JOIN project pr ON pr.id = s.place_id
         LEFT JOIN teamspace ts ON ts.id = s.place_id
        WHERE s.workspace_id = $1
        ORDER BY lower(COALESCE(pr.name, ts.name)), s.place_id, s.page_id IS NOT NULL, lower(p.title), s.id`,
      [workspaceId],
    );
    return {
      status: "ok" as const,
      ...setting.rows[0]!,
      shares: rows.map(toShare),
    };
  });
}

export type AllowPublicSharesResult =
  | { status: "changed" }
  /** Nothing changed. shares is how many links would open again, to be passed on as confirmed. */
  | { status: "confirmation_required"; shares: number }
  | VersionConflict
  | { status: AdministrationDenied };

/** Whether the workspace allows public shares. Off, every link rests at once. */
export function allowPublicShares(
  actor: Actor,
  workspaceId: string,
  input: { allowed: boolean; version: number; confirmed: number | null },
): Promise<AllowPublicSharesResult> {
  return withActingAccount(actor, async (client) => {
    const denied = await deniedFor(client, actor, workspaceId);
    if (denied) return { status: denied };
    const { rows } = await client.query<{
      result: Exclude<
        AllowPublicSharesResult,
        { status: AdministrationDenied }
      >;
    }>("SELECT app.change_public_shares($1, $2, $3, $4) AS result", [
      workspaceId,
      input.allowed,
      input.version,
      input.confirmed,
    ]);
    return rows[0]!.result;
  });
}

/**
 * What of the workspace is public right now, for everybody who sees the place it lies in. One query
 * for the sidebar, the trees and the pages; publicThrough tells it of a single page.
 */
export function readPublicMarks(
  actor: Actor,
  workspaceId: string,
): Promise<PublicMarks> {
  if (!UUID.test(workspaceId)) {
    return Promise.resolve({ teamspaces: [], pages: [] });
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      placeId: string;
      pageId: string | null;
    }>(
      `SELECT place_id AS "placeId", page_id AS "pageId" FROM app.public_marks($1)`,
      [workspaceId],
    );
    return {
      teamspaces: rows.flatMap((it) => (it.pageId ? [] : it.placeId)),
      pages: rows.flatMap((it) => it.pageId ?? []),
    };
  });
}
