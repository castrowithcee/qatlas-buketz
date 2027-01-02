import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { fieldValuesSql, type FieldValues } from "@/lib/fields/values";
import { withActingAccount } from "@/lib/db";
import {
  clientHasPlacePermission,
  type ContentPlaceKind,
} from "@/lib/permissions";
import { personSql } from "@/lib/tasks/sql";
import { pageSymbol, pageSymbolSql } from "@/lib/symbols/read";
import type { PageSymbol } from "@/lib/symbols/rules";
import type { Claim } from "@/lib/tasks";
import { labelsOfTypes, typeSql } from "./page-types";
import { pageReviewSql } from "./review-sql";
import type { PageReview } from "./review-rules";
import type { PageProtection } from "./rules";

/**
 * The pages of a place, a project, a teamspace or a personal area, as a tree. Reading needs
 * project.view, writing project.edit. Who worked when and the earlier versions need project.history,
 * for what is from another place also that of app.sees_page_past.
 */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PagePlace = { kind: ContentPlaceKind; id: string };

export type Page = {
  id: string;
  /** Of the three only the one of the kind of place the page lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  personalId: string | null;
  /** Null for a top page of its place. */
  parentId: string | null;
  title: string;
  /** Of the catalog of the workspace, in its order, inactive ones too. */
  labels: string[];
  /** Deprecated, see page-types.ts. */
  type: string;
  /** What the fields are, listPageFields tells. */
  customFields: FieldValues;
  /** Whether it can be changed, see protection.ts. */
  protection: PageProtection;
  version: number;
  /** Of the content. It changes without a new version, and the other way round. */
  revision: number;
  hasChildren: boolean;
  /** Calendar date of the current version in UTC. */
  updatedOn: string;
  /** Calendar date of the creation in UTC. */
  createdOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdBy: string | null;
  createdByToken: string | null;
  createdAt: string | null;
  updatedBy: string | null;
  updatedByToken: string | null;
  updatedAt: string | null;
};

/** The last change of a page, its content included. */
export type LastChange = {
  /** Calendar date in UTC, or with project.history in the time zone asked for: for others that zone
   * would narrow down the time. */
  on: string;
  /** When and who only with project.history, null without it. */
  at: string | null;
  /** Also null when the log does not show who changed the content. */
  by: Claim["claimant"] | null;
};
type PageFields = Page & {
  // Only read when they are asked for.
  workspaceId: string;
  lastChange: LastChange;
  symbol: PageSymbol | null;
  /** Null while nobody is to check it. */
  review: PageReview | null;
};
export type PageField = keyof PageFields;

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
/**
 * Whether the actor may know who did something to the page `p` at that time, and when: with the
 * right to the history of its place, unless it happened in another one that keeps it.
 */
export const seesPastSql = (at: string) =>
  `(p.place_id IN (SELECT app.places_with_permission('project.history')) AND app.sees_page_past(p.id, ${at}))`;
const forPast = (at: string, value: string) =>
  `CASE WHEN ${seesPastSql(at)} THEN ${value} END`;

const LAST_CONTENT = `page_head h
  LEFT JOIN page_change c ON c.page_id = h.page_id AND c.revision = h.revision
  LEFT JOIN page_state s ON s.page_id = h.page_id AND s.revision = h.state_revision
                        AND s.revision > 0`;
/** Time of the last change of a page `p`. */
export const LAST_CHANGED_AT = `GREATEST(p.titled_at,
  (SELECT COALESCE(c.created_at, s.created_at) FROM ${LAST_CONTENT} WHERE h.page_id = p.id))`;

/**
 * The last change of a page `p` as JSON. Title and labels have an entry with who set them, the content
 * the log of its changes. Where the actor does not see the latest change, its checkpoint still says
 * when it was made. `zone`: the time zone of the date as SQL.
 */
export const lastChangeSql = (zone: string) => `(
  SELECT json_build_object(
           'on', to_char(l.at AT TIME ZONE CASE WHEN x.history THEN ${zone} ELSE 'UTC' END,
                         'YYYY-MM-DD'),
           'at', CASE WHEN x.history THEN ${instant("l.at")} END,
           'by', CASE WHEN x.history AND w.known THEN json_build_object(
                   'type', CASE WHEN w.token IS NULL THEN 'account' ELSE 'agent' END,
                   -- Only the own tokens are visible.
                   'tokenName', (SELECT k.name FROM api_token k WHERE k.id = w.token),
                   'account', ${personSql("w.account")}) END)
    FROM ${LAST_CONTENT}
    LEFT JOIN page_version t ON t.page_id = h.page_id AND t.number = p.title_version
   CROSS JOIN LATERAL (SELECT COALESCE(c.created_at, s.created_at) AS content) m
   CROSS JOIN LATERAL (SELECT GREATEST(p.titled_at, m.content) AS at) l
   CROSS JOIN LATERAL (
     SELECT CASE WHEN m.content > p.titled_at THEN c.page_id IS NOT NULL ELSE true END AS known,
            CASE WHEN m.content > p.titled_at THEN c.created_by ELSE t.created_by END AS account,
            CASE WHEN m.content > p.titled_at THEN c.created_by_token
                 ELSE t.created_by_token END AS token) w
   CROSS JOIN LATERAL (
     SELECT ${seesPastSql("l.at")} AS history) x
   WHERE h.page_id = p.id)`;

/**
 * What a page `p` itself has against changes. Where it is both, whoever may change it only has the lock before
 * them, and everybody else the restriction.
 */
export const PROTECTION = `CASE WHEN p.restricted AND NOT (p.protection = 'locked' AND app.may_change_page(p.id))
  THEN 'restricted' ELSE p.protection END`;

/** The labels of a page `p` as an array. */
export const PAGE_LABEL_IDS =
  "ARRAY(SELECT x.label_id FROM page_label x WHERE x.page_id = p.id)";
/** The values of the custom fields of a page `p`. */
export const PAGE_FIELD_VALUES = fieldValuesSql("page_id", "p.id");
/** An array of labels as JSON in the order of the catalog. Whoever does not see the catalog gets them all the same. */
export const labelsSql = (labelIds: string) => `(
  SELECT COALESCE(json_agg(x.id ORDER BY l.position, x.id), '[]'::json)
    FROM unnest(${labelIds}) x (id) LEFT JOIN label l ON l.id = x.id)`;

const FIELD_SQL: Record<PageField, string> = {
  id: "p.id",
  workspaceId: "p.workspace_id",
  projectId: "CASE WHEN pl.kind = 'project' THEN p.place_id END",
  teamspaceId: "CASE WHEN pl.kind = 'teamspace' THEN p.place_id END",
  personalId: "CASE WHEN pl.kind = 'personal' THEN p.place_id END",
  parentId: "p.parent_id",
  title: "p.title",
  labels: labelsSql(PAGE_LABEL_IDS),
  type: typeSql("p.workspace_id", PAGE_LABEL_IDS),
  customFields: PAGE_FIELD_VALUES,
  protection: PROTECTION,
  version: "p.version",
  revision: "(SELECT h.revision FROM page_head h WHERE h.page_id = p.id)",
  hasChildren: "EXISTS (SELECT 1 FROM page c WHERE c.parent_id = p.id)",
  updatedOn: "to_char(p.titled_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdOn: "to_char(p.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')",
  createdBy: forPast("p.created_at", "p.created_by"),
  createdByToken: forPast("p.created_at", "p.created_by_token"),
  createdAt: forPast("p.created_at", instant("p.created_at")),
  updatedBy: forPast("p.titled_at", "v.created_by"),
  updatedByToken: forPast("p.titled_at", "v.created_by_token"),
  updatedAt: forPast("p.titled_at", instant("p.titled_at")),
  lastChange: lastChangeSql("'UTC'"),
  symbol: pageSymbolSql("p.id"),
  review: pageReviewSql,
};
export const PAGE_FIELDS = (Object.keys(FIELD_SQL) as PageField[]).filter(
  (field) => !["lastChange", "symbol", "review", "workspaceId"].includes(field),
);

const columns = (fields: readonly PageField[]) =>
  fields.map((field) => `${FIELD_SQL[field]} AS "${field}"`).join(", ");
// Only who may see the history sees that entry.
const TABLES = `page p JOIN place pl ON pl.id = p.place_id
  LEFT JOIN page_version v ON v.page_id = p.id AND v.number = p.title_version`;

export async function selectPage(
  client: PoolClient,
  pageId: string,
  fields: readonly PageField[],
): Promise<Partial<Page> | null> {
  const result = await client.query<Partial<Page>>(
    `SELECT ${columns(fields)} FROM ${TABLES} WHERE p.id = $1`,
    [pageId],
  );
  return result.rows[0] ?? null;
}

/** The named fields of a page; null when the actor does not see its place. */
export function getPage(
  actor: Actor,
  pageId: string,
  fields: readonly PageField[] = PAGE_FIELDS,
): Promise<Partial<Page> | null> {
  if (!UUID.test(pageId)) return Promise.resolve(null);
  return withActingAccount(actor, (client) =>
    selectPage(client, pageId, fields),
  );
}

/** Whether a page `p` has one of the labels, or none at all where null is among them. `ids`: the others as SQL. */
function hasLabelSql(labels: (string | null)[], ids: string): string {
  const has = (which: string) =>
    `EXISTS (SELECT 1 FROM page_label x WHERE x.page_id = p.id AND ${which})`;
  const any = has(`x.label_id = ANY (${ids}::uuid[])`);
  return labels.includes(null) ? `(NOT ${has("true")} OR ${any})` : any;
}

/** Sort key of the last entry of a part of a level. */
export type PageCursor = { position: string; id: string };

export type ListPagesResult =
  | {
      status: "ok";
      items: Partial<PageFields>[];
      /** Where the next part starts; null at the end. */
      next: PageCursor | null;
    }
  /** The parent is none the actor sees in this place. */
  | { status: "not_found" }
  | { status: "unknown_parent" };

/** One level of the tree of a place, in its order: the top pages or the children of one. */
export function listPages(
  actor: Actor,
  place: PagePlace,
  input: {
    parentId?: string | null;
    /** Only pages with one of these labels, null for those without any. */
    labels?: (string | null)[];
    /** Deprecated, see page-types.ts: only pages of one of these types. */
    types?: string[];
    limit: number;
    after: PageCursor | null;
    fields: readonly PageField[];
  },
): Promise<ListPagesResult> {
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasPlacePermission(
        client,
        place.kind,
        place.id,
        "project.view",
      ))
    ) {
      return { status: "not_found" as const };
    }
    const parentId = input.parentId ?? null;
    if (parentId !== null && !(await isPageOf(client, place.id, parentId))) {
      return { status: "unknown_parent" as const };
    }
    const filters = input.labels ? [input.labels] : [];
    if (input.types) {
      filters.push(await labelsOfTypes(client, place.id, input.types));
    }
    // Two conditions, so that each uses its partial index.
    const level =
      parentId === null
        ? "p.place_id = $1 AND p.parent_id IS NULL"
        : "p.parent_id = $1";
    // One extra row tells whether another part follows.
    const result = await client.query<{
      id: string;
      key: string;
      json: Partial<PageFields>;
    }>(
      `SELECT p.id, p.position::text AS key,
              (SELECT row_to_json(f) FROM (SELECT ${columns(input.fields)}) f) AS json
         FROM ${TABLES}
        WHERE ${level}
          AND ($2::numeric IS NULL OR (p.position, p.id) > ($2::numeric, $3::uuid))
          ${filters.map((labels, i) => `AND ${hasLabelSql(labels, `$${i + 5}`)}`).join(" ")}
        ORDER BY p.position, p.id
        LIMIT $4`,
      [
        parentId ?? place.id,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
        ...filters.map((labels) => labels.filter((id) => id !== null)),
      ],
    );
    const items = result.rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ json }) =>
        json.symbol ? { ...json, symbol: pageSymbol(json.symbol) } : json,
      ),
      next:
        last && result.rows.length > input.limit
          ? { position: last.key, id: last.id }
          : null,
    };
  });
}

/** Whether the id names a page of the place that the actor sees. */
export async function isPageOf(
  client: PoolClient,
  placeId: string,
  pageId: string,
): Promise<boolean> {
  if (!UUID.test(pageId)) return false;
  const result = await client.query(
    "SELECT 1 FROM page WHERE id = $1 AND place_id = $2",
    [pageId, placeId],
  );
  return result.rows.length === 1;
}
