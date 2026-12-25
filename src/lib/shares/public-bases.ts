import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { BaseFilter } from "@/lib/bases/entry-filter";
import { summarizeBaseEntries } from "@/lib/bases/entry-query";
import { resolveShownBase } from "@/lib/bases/page-views";
import { loadPublicSource } from "@/lib/bases/public-content";
import {
  planPublicBase,
  type PublicBasePlan,
  type PublicBaseRefusal,
} from "@/lib/bases/public-rules";
import type { BaseViewPresentation } from "@/lib/bases/rules";
import { withLanes } from "@/lib/bases/view-options";
import { withActingAccount } from "@/lib/db";
import {
  baseBlockKey,
  listBaseBlocks,
  type BaseBlock,
} from "@/lib/pages/collab/targets";
import { UUID } from "./shared";

/**
 * Bases on public pages. A block shows its base to everybody only once somebody has confirmed exactly that, for one
 * public link: a person who manages the place of the page and the base. It holds what the view showed then, see
 * app.public_base. Ending it takes only one of the two.
 */

export type PublicBaseStand =
  | "private"
  | "public"
  /** The view shows something else by now. What was confirmed stays public. */
  | "differs"
  /** Confirmed, but nothing is shown, such as when a field of the filter has become something else. */
  | "withheld";

/** The public link that a page is read through. */
export type PublicLinkTarget = {
  id: string;
  /** The page or teamspace that the link was made for. */
  kind: "page" | "teamspace";
  title: string;
  /** Whether search engines may list its pages. */
  searchable: boolean;
};

export type PagePublicBase = BaseBlock & {
  /** Null for somebody who only manages the base. */
  link: PublicLinkTarget | null;
  /** Names of the base and its table, null for somebody who does not see it. */
  name: string | null;
  table: string | null;
  stand: PublicBaseStand;
  /** Of what is confirmed, to end it. */
  grantId: string | null;
  /** Whether the actor may show it: who manages the page and the base. */
  canPublish: boolean;
};

type Page = {
  id: string;
  title: string;
  placeId: string;
  /** Whether the actor manages its place. */
  manages: boolean;
  blocks: BaseBlock[];
};

/** Null when the actor does not see the page. For a token nobody publishes anything. */
async function selectPage(
  client: PoolClient,
  actor: Actor,
  pageId: string,
): Promise<Page | null> {
  if (actor.tokenId !== undefined || !UUID.test(pageId)) return null;
  const { rows } = await client.query<
    Omit<Page, "blocks"> & { content: { content?: unknown[] } | null }
  >(
    `SELECT p.id, p.title, p.place_id AS "placeId",
            app.has_place_permission(p.place_id, 'project.manage') AS manages,
            (SELECT c.content FROM page_content c WHERE c.page_id = p.id) AS content
       FROM page p WHERE p.id = $1`,
    [pageId],
  );
  if (!rows[0]) return null;
  const { content, ...page } = rows[0];
  return { ...page, blocks: listBaseBlocks(content?.content ?? []) };
}

/** The links that show the page: its own, those of the pages above and that of the teamspace. */
async function selectLinks(
  client: PoolClient,
  page: Page,
): Promise<PublicLinkTarget[]> {
  if (!page.manages) return [];
  const { rows } = await client.query<PublicLinkTarget>(
    `WITH RECURSIVE above (id, depth) AS (
       SELECT $1::uuid, 0
       UNION ALL
       SELECT p.parent_id, a.depth + 1 FROM above a JOIN page p ON p.id = a.id WHERE p.parent_id IS NOT NULL
     )
     SELECT s.id, CASE WHEN s.page_id IS NULL THEN 'teamspace' ELSE 'page' END AS kind,
            COALESCE(p.title, t.name) AS title, s.searchable
       FROM public_share s
       LEFT JOIN above a ON a.id = s.page_id
       LEFT JOIN page p ON p.id = s.page_id
       LEFT JOIN teamspace t ON t.id = s.teamspace_id
      WHERE a.id IS NOT NULL OR s.teamspace_id = $2
      ORDER BY a.depth NULLS LAST`,
    [page.id, page.placeId],
  );
  return rows;
}

type Grant = BaseBlock & {
  id: string;
  shareId: string;
  print: string;
  version: number;
  withheld: boolean;
};
/** As far as the actor manages the page or the base. */
const selectGrants = async (
  client: PoolClient,
  pageId: string,
): Promise<Grant[]> =>
  (
    await client.query<Grant>(
      `SELECT id, share_id AS "shareId", base_id AS "baseId", view_id AS "viewId", print, version, withheld
         FROM public_base WHERE page_id = $1 ORDER BY base_id, id`,
      [pageId],
    )
  ).rows;

type Planned = {
  status: "ok";
  base: string;
  table: string;
  view: string | null;
  presentation: BaseViewPresentation;
  plan: PublicBasePlan;
  print: string;
};
export type PublicBaseDenied =
  | PublicBaseRefusal
  /** Names a view that is gone, or a personal one of somebody else. */
  | "unavailable_view"
  | "no_table"
  | "personal_area";

const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

/** The same for the same content, in whatever order its keys stand. */
const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value !== null && typeof value === "object"
      ? Object.entries(value)
          .filter(([, one]) => one !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, one]) => [key, sorted(one)])
      : value;

/** What the block shows now, as it would be made public. Null when the actor does not see the base. */
async function planBlock(
  actor: Actor,
  pageId: string,
  { baseId, viewId }: BaseBlock,
): Promise<Planned | { status: PublicBaseDenied } | null> {
  const found = await resolveShownBase(actor, pageId, {
    baseId,
    ...(viewId && { viewId }),
  });
  if (!found) return null;
  if (!found.table) return { status: "no_table" };
  if (found.viewUnavailable) return { status: "unavailable_view" };
  const { table, view } = found;
  const source = await loadPublicSource(actor, baseId, table.id);
  if (!source) return null;
  const plan = planPublicBase(
    { tableId: table.id, fields: source.fields },
    source.uses,
    withLanes(view.options, source.fields, view.presentation),
    view.presentation,
    view.ignored,
  );
  if (typeof plan === "string") return { status: plan };
  return {
    status: "ok",
    base: found.base.name,
    table: table.name,
    view: view.name,
    presentation: view.presentation,
    plan,
    print: hash(sorted(plan.definition)),
  };
}

type Place = { manages: boolean; isPrivate: boolean };
const selectBasePlace = async (
  client: PoolClient,
  baseId: string,
): Promise<Place> => {
  const { rows } = await client.query<Place>(
    `SELECT app.has_place_permission(pl.id, 'project.manage') AS manages, pl.area_id IS NOT NULL AS "isPrivate"
       FROM place pl JOIN base b ON b.id = pl.id WHERE pl.id = $1`,
    [baseId],
  );
  return rows[0] ?? { manages: false, isPrivate: false };
};

/**
 * How it stands with the bases on the page, for each link that shows the page. Who manages neither the page nor a
 * base learns nothing. Null when the actor does not see the page.
 */
export async function getPagePublicBases(
  actor: Actor,
  pageId: string,
  /** Only this one. */
  only?: BaseBlock,
): Promise<PagePublicBase[] | null> {
  const found = await withActingAccount(actor, async (client) => {
    const page = await selectPage(client, actor, pageId);
    if (page && only) {
      page.blocks = page.blocks.filter(
        (block) => baseBlockKey(block) === baseBlockKey(only),
      );
    }
    if (!page || page.blocks.length === 0) return page && { page };
    return {
      page,
      links: await selectLinks(client, page),
      grants: await selectGrants(client, page.id),
      places: await inTurn(page.blocks, ({ baseId }) =>
        selectBasePlace(client, baseId),
      ),
    };
  });
  if (!found) return null;
  const { page, links = [], grants = [], places = [] } = found;
  const result: PagePublicBase[] = [];
  for (const [at, block] of page.blocks.entries()) {
    const { manages, isPrivate } = places[at]!;
    const own = grants.filter(
      (grant) => baseBlockKey(grant) === baseBlockKey(block),
    );
    if (page.manages ? links.length === 0 : own.length === 0) continue;
    const planned = await planBlock(actor, page.id, block);
    const names =
      planned?.status === "ok"
        ? { name: planned.base, table: planned.table }
        : { name: await nameOf(actor, block.baseId), table: null };
    const standOf = (grant: Grant | undefined): PublicBaseStand => {
      if (!grant) return "private";
      if (grant.withheld) return "withheld";
      // Whoever does not see the base cannot tell.
      return planned &&
        (planned.status !== "ok" || planned.print !== grant.print)
        ? "differs"
        : "public";
    };
    const add = (link: PublicLinkTarget | null, grant: Grant | undefined) => {
      // Of a base that is hidden nothing but that it is public.
      if (!grant && names.name === null) return;
      result.push({
        ...block,
        ...names,
        link,
        stand: standOf(grant),
        grantId: grant?.id ?? null,
        canPublish: page.manages && manages && !isPrivate,
      });
    };
    if (page.manages) {
      for (const link of links) {
        add(
          link,
          own.find(({ shareId }) => shareId === link.id),
        );
      }
    } else for (const grant of own) add(null, grant);
  }
  return result;
}

/** One after the other: they share a connection. */
async function inTurn<T, R>(all: T[], run: (one: T) => Promise<R>) {
  const done: R[] = [];
  for (const one of all) done.push(await run(one));
  return done;
}

const nameOf = (actor: Actor, baseId: string): Promise<string | null> =>
  withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ name: string }>(
      "SELECT name FROM base WHERE id = $1",
      [baseId],
    );
    return rows[0]?.name ?? null;
  });

export type PublicBaseTarget = BaseBlock & {
  pageId: string;
  /** Of the public link. */
  shareId: string;
};
export type PublicBasePreview = {
  /** Stands for all that is told here but the number of entries, to be confirmed as such. */
  seen: string;
  page: string;
  link: PublicLinkTarget;
  base: string;
  table: string;
  /** Null for one that is made for this place, and without any. */
  view: string | null;
  presentation: BaseViewPresentation;
  /** Of the table, which alone decides which entries there are. */
  filter: BaseFilter;
  tableId: string;
  /** Null when counting takes too long. */
  entries: number | null;
  /** Whether it is public already, as the view was then. */
  isRenewal: boolean;
} & Omit<PublicBasePlan, "definition">;
export type PreviewPublicBaseResult =
  | ({ status: "ok" } & PublicBasePreview)
  /** not_found: also when the page has no such block or no such link any more. */
  | { status: "not_found" | "forbidden" | "switched_off" | PublicBaseDenied };

type Prepared = {
  status: "ok";
  preview: PublicBasePreview;
  definition: PublicBasePlan["definition"];
  print: string;
  version: number | null;
};

async function prepare(
  actor: Actor,
  { pageId, shareId, ...block }: PublicBaseTarget,
): Promise<Prepared | Exclude<PreviewPublicBaseResult, { status: "ok" }>> {
  if (actor.tokenId !== undefined) return { status: "forbidden" };
  const found = await withActingAccount(actor, async (client) => {
    const page = await selectPage(client, actor, pageId);
    if (!page) return { status: "not_found" as const };
    if (!page.manages) return { status: "forbidden" as const };
    const link = (await selectLinks(client, page)).find(
      ({ id }) => id === shareId,
    );
    if (
      !link ||
      !page.blocks.some((it) => baseBlockKey(it) === baseBlockKey(block))
    ) {
      return { status: "not_found" as const };
    }
    const setting = await client.query<{ allowed: boolean }>(
      `SELECT s.public_shares AS allowed FROM workspace_setting s JOIN page p ON p.workspace_id = s.workspace_id
        WHERE p.id = $1`,
      [pageId],
    );
    if (!setting.rows[0]!.allowed) return { status: "switched_off" as const };
    const place = await selectBasePlace(client, block.baseId);
    if (!place.manages) return { status: "forbidden" as const };
    if (place.isPrivate) return { status: "personal_area" as const };
    const grant = (await selectGrants(client, pageId)).find(
      (it) =>
        it.shareId === shareId && baseBlockKey(it) === baseBlockKey(block),
    );
    return { status: "ok" as const, page, link, grant };
  });
  if (found.status !== "ok") return found;
  const planned = await planBlock(actor, pageId, block);
  if (!planned) return { status: "not_found" };
  if (planned.status !== "ok") return planned;
  const { page, link, grant } = found;
  const { base, table, view, presentation, plan, print } = planned;
  const { definition, ...told } = plan;
  const shown = {
    page: page.title,
    link,
    ...{ base, table, view, presentation, isRenewal: grant !== undefined },
    ...{ filter: definition.filter, tableId: definition.tableId },
    ...told,
  };
  const count = await summarizeBaseEntries(
    actor,
    block.baseId,
    definition.tableId,
    { filter: definition.filter },
  );
  return {
    status: "ok",
    preview: {
      seen: hash(sorted([shown, print, page.id, baseBlockKey(block)])),
      ...shown,
      entries: count.status === "ok" ? count.count : null,
    },
    ...{ definition, print, version: grant?.version ?? null },
  };
}

/** What everybody could read then, and what not. Changes nothing. */
export async function previewPublicBase(
  actor: Actor,
  target: PublicBaseTarget,
): Promise<PreviewPublicBaseResult> {
  const prepared = await prepare(actor, target);
  return prepared.status === "ok"
    ? { status: "ok", ...prepared.preview }
    : prepared;
}

export type PublishBaseResult =
  | { status: "published" }
  /** Something else would become public by now. Nothing happened. */
  | { status: "changed" }
  | Exclude<PreviewPublicBaseResult, { status: "ok" }>;

/** Shows what `seen` of the preview stands for, also in place of what was confirmed before. */
export async function publishBase(
  actor: Actor,
  target: PublicBaseTarget,
  seen: string,
): Promise<PublishBaseResult> {
  const prepared = await prepare(actor, target);
  if (prepared.status !== "ok") return prepared;
  if (prepared.preview.seen !== seen) return { status: "changed" };
  const { definition, print, version } = prepared;
  const { rows } = await withActingAccount(actor, (client) =>
    client.query<{ done: boolean }>(
      "SELECT app.publish_base($1, $2, $3, $4, $5, $6::jsonb, $7, $8) AS done",
      [
        target.shareId,
        target.pageId,
        target.baseId,
        definition.tableId,
        target.viewId,
        JSON.stringify(definition),
        print,
        version,
      ],
    ),
  );
  return { status: rows[0]!.done ? "published" : "changed" };
}

/** Nothing of it can be read from then on. For who manages the page or the base. */
export function endPublicBase(
  actor: Actor,
  grantId: string,
): Promise<{ status: "ended" | "not_found" }> {
  if (!UUID.test(grantId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const { rowCount } = await client.query(
      "DELETE FROM public_base WHERE id = $1",
      [grantId],
    );
    return { status: rowCount ? "ended" : "not_found" };
  });
}

export type PublicBaseUse = {
  grantId: string;
  /** Null for a page that the actor does not see. */
  page: { id: string; title: string } | null;
  table: string;
};

/** Where the base is public, for who manages it. Empty for everybody else. */
export function listPublicBaseUses(
  actor: Actor,
  baseId: string,
): Promise<PublicBaseUse[]> {
  if (!UUID.test(baseId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    if (
      actor.tokenId !== undefined ||
      !(await selectBasePlace(client, baseId)).manages
    ) {
      return [];
    }
    const { rows } = await client.query<PublicBaseUse>(
      `SELECT b.id AS "grantId", t.name AS table,
              CASE WHEN p.id IS NOT NULL THEN json_build_object('id', p.id, 'title', p.title) END AS page
         FROM public_base b
         JOIN base_table t ON t.id = b.table_id
         LEFT JOIN page p ON p.id = b.page_id
        WHERE b.base_id = $1
        ORDER BY lower(p.title) NULLS LAST, lower(t.name), b.id`,
      [baseId],
    );
    return rows;
  });
}
