import { setTimeout as pause } from "node:timers/promises";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  selectEntries,
  type EntryInput,
  type EntryPage,
} from "@/lib/db/entries";
import {
  exportedFieldValuesSql,
  hasOptions,
  selectNamedValues,
  withPageFields,
  type ExportedFieldValues,
  type FieldType,
  type NamedFieldValue,
} from "@/lib/fields";
import {
  exportedHiddenLinksSql,
  exportedLinksSql,
  type Link,
} from "@/lib/links/read";
import { log } from "@/lib/log";
import {
  inScopeSql,
  isPrivateTaskSql,
  PRIVATE_PLACES,
  type ExportScope,
} from "@/lib/places/private";
import { instant, personSql, utcDate } from "@/lib/tasks/sql";
import {
  ConversionError,
  hideTargets,
  openPage,
  renderPage,
  type RenderInput,
  type Source,
  type StoredPage,
  type Target,
} from "./collab";
import {
  selectRevision,
  VERSION_COLUMNS,
  VERSION_HAS_CONTENT,
  versionIsSeen,
} from "./content-sql";
import { selectTitles } from "./content-titles";
import { typeSql } from "./page-types";
import {
  labelsSql,
  lastChangeSql,
  PAGE_LABEL_IDS,
  PROTECTION,
  seesPastSql,
  UUID,
  type LastChange,
} from "./read";
import type { PageProtection } from "./rules";
import type { PageVersion } from "./versions";

/**
 * The pages of a workspace for its export. What can be large is read apart from the pages: the
 * content of a page or a version one at a time, the versions of all pages of a list at once. Row
 * level security decides what there is to read.
 */

type Person = { id: string; name: string };

type FormerField = {
  id: string;
  name: string;
  type: FieldType;
  /** Null for a type without options. */
  options: { id: string; name: string }[] | null;
};

export type ExportedPage = {
  id: string;
  /** Of the two only the one of the kind of place the page lies in is set. */
  projectId: string | null;
  teamspaceId: string | null;
  /** Only in an export of the own personal area, null for a page of a project there. */
  personalId?: string | null;
  parentId: string | null;
  position: string;
  title: string;
  /** Ids of the labels, in the order of the catalog. */
  labels: string[];
  /** Deprecated, see page-types.ts. */
  type: string;
  customFields: ExportedFieldValues;
  /** The fields of these that belong to a project the page has left, whether the actor sees that or not. */
  formerFields: FormerField[];
  protection: PageProtection;
  /** As in a page archive, left out while nobody is to check the page. */
  review?: ArchivedReview;
  links: Omit<Link, "title" | "shortId">[];
  /** Number of further ones. */
  hiddenLinks: number;
  createdOn: string;
  /** Of the last change of title, type or content. */
  updatedOn: string;
  // Who worked when is only shown with project.history, null without it.
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: Person | null;
  createdByAgent: boolean | null;
  updatedBy: Person | null;
  updatedByAgent: boolean | null;
  /** Whether versions are missing that belong to the history of another place. Null like the versions. */
  hiddenVersions: boolean | null;
};

/**
 * The pages that the actor sees in projects and teamspaces of a workspace, by id. Other kinds of
 * places and projects in personal areas are no part of an export. seesHistory: whether it may read the
 * versions of the page. An unknown workspace has none. own: the pages of the own personal area instead.
 */
export function listPagesForExport(
  actor: Actor,
  workspaceId: string,
  input: { limit: number; after: string | null },
  scope: ExportScope = "team",
): Promise<{
  items: { page: ExportedPage; seesHistory: boolean }[];
  next: string | null;
}> {
  return withActingAccount(actor, async (client) => {
    // One extra row tells whether another page follows.
    const listed = await client.query<{ id: string }>(
      `SELECT p.id FROM page p
        WHERE p.workspace_id = $1 AND p.deleted_at IS NULL
          AND ${scope === "own" ? inScopeSql(scope, "p.place_id") : "p.place_id IN (SELECT id FROM place WHERE kind IN ('project', 'teamspace') AND area_id IS NULL)"}
          AND ($2::uuid IS NULL OR p.id > $2::uuid)
        ORDER BY p.id
        LIMIT $3`,
      [workspaceId, input.after, input.limit + 1],
    );
    const ids = listed.rows.slice(0, input.limit).map(({ id }) => id);
    if (ids.length === 0) return { items: [], next: null };

    const { rows } = await withPageFields(client, ids, () =>
      client.query<
        Omit<ExportedPage, `updated${string}` | "review"> & {
          review: ArchivedReview | null;
          lastChange: LastChange;
          seesHistory: boolean;
        }
      >(
        `SELECT p.id, CASE WHEN pl.kind = 'project' THEN p.place_id END AS "projectId",
              CASE WHEN pl.kind = 'teamspace' THEN p.place_id END AS "teamspaceId",
              ${scope === "own" ? `CASE WHEN pl.kind = 'personal' THEN p.place_id END AS "personalId",` : ""}
              p.parent_id AS "parentId", p.position::text AS position, p.title,
              ${labelsSql(PAGE_LABEL_IDS)} AS labels,
              ${typeSql("p.workspace_id", PAGE_LABEL_IDS)} AS type,
              ${exportedFieldValuesSql("page_id", "p.id")} AS "customFields",
              (SELECT COALESCE(json_agg(json_build_object('id', f.id, 'name', f.name, 'type', f.type, 'options', (
                        SELECT COALESCE(json_agg(json_build_object('id', o.id, 'name', o.name)
                                                 ORDER BY o.position, o.id), '[]'::json)
                          FROM field_option o WHERE o.definition_id = f.id))
                        ORDER BY lower(f.name), f.id), '[]'::json)
                 FROM field_value v JOIN field_definition f ON f.id = v.definition_id
                WHERE v.page_id = p.id AND f.project_id <> p.place_id) AS "formerFields",
              ${PROTECTION} AS protection,
              ${archivedReviewSql} AS review,
              (SELECT COALESCE(json_agg(json_build_object(
                        'direction', e.direction, 'origin', e.origin, 'kind', e.kind, 'id', e.id)
                        ORDER BY e.direction, e.origin, e.kind, e.id), '[]'::json)
                 FROM (${exportedLinksSql("'page'", "p.id", scope)}) e) AS links,
              ${exportedHiddenLinksSql("'page'", "p.id", scope)} AS "hiddenLinks",
              ${utcDate("p.created_at")} AS "createdOn",
              CASE WHEN x.creation THEN ${instant("p.created_at")} END AS "createdAt",
              CASE WHEN x.creation THEN ${personSql("p.created_by")} END AS "createdBy",
              CASE WHEN x.creation THEN p.created_by_token IS NOT NULL END AS "createdByAgent",
              ${lastChangeSql("'UTC'")} AS "lastChange",
              CASE WHEN x.history THEN app.hides_page_past(p.id) END AS "hiddenVersions",
              x.history AS "seesHistory"
         FROM page p JOIN place pl ON pl.id = p.place_id
        CROSS JOIN LATERAL (
          SELECT p.place_id IN (SELECT app.places_with_permission('project.history')) AS history,
                 ${seesPastSql("p.created_at")} AS creation) x
        WHERE p.id = ANY ($1::uuid[])
        ORDER BY p.id`,
        [ids],
      ),
    );
    // Never leaves one out without a word.
    if (rows.length !== ids.length) {
      throw new Error("A listed page cannot be read");
    }
    return {
      items: rows.map(({ lastChange, seesHistory, review, ...page }) => ({
        page: {
          ...page,
          formerFields: page.formerFields.map((field) =>
            hasOptions(field.type) ? field : { ...field, options: null },
          ),
          ...(review && { review }),
          updatedOn: lastChange.on,
          updatedAt: lastChange.at,
          updatedBy: lastChange.by?.account ?? null,
          updatedByAgent: lastChange.by && lastChange.by.type === "agent",
        },
        seesHistory,
      })),
      next: listed.rows.length > input.limit ? ids.at(-1)! : null,
    };
  });
}

/** What an export shows of the content of a page or a version. */
export type ExportedContent = {
  /** The blocks as JSON text, null when they cannot be read. */
  content: string | null;
  contentUnreadable: boolean;
};

/** The current content, with HIDDEN_TARGET for the ids of objects that the actor does not see. */
export async function readPageForExport(
  actor: Actor,
  pageId: string,
  scope: ExportScope = "team",
): Promise<ExportedContent> {
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, pageId),
  );
  if (!stored) throw new Error("A listed page cannot be read");
  return contentOf(
    actor,
    stored.placeId,
    stored.source,
    { page: pageId },
    scope,
  );
}

/** The same for a page of a template, as seen from the place. own: the parts and files of the template. */
export const readTemplatePageForExport = (
  actor: Actor,
  placeId: string,
  { id, json }: { id: string; json: string },
  own: Target[],
): Promise<ExportedContent> =>
  contentOf(actor, placeId, { json }, { page: id }, "team", own);

/**
 * Content that is broken for good must not keep everybody from exporting the rest: it is left out
 * and says so. Whatever may pass is an error.
 */
async function contentOf(
  actor: Actor,
  placeId: string,
  /** Null when not everything it consists of is there. */
  source: Source | StoredPage | null,
  /** For the log. */
  where: { page: string; version?: number },
  scope: ExportScope,
  /** What the actor sees besides, such as the other pages of a template. */
  own: Target[] = [],
): Promise<ExportedContent> {
  const unreadable = (code: string) => {
    log("error", "content left out of an export", { ...where, code });
    return { content: null, contentUnreadable: true };
  };
  if (!source) return unreadable("incomplete");
  const opened = await convert(() => openPage(source));
  if ("failure" in opened) return unreadable(opened.failure);
  if (!opened.result.ok) return unreadable(opened.result.error.code);

  let { page } = opened.result;
  const { targets } = opened.result;
  if (targets.length > 0) {
    const seen = await withActingAccount(actor, (client) =>
      selectVisible(client, placeId, targets, scope),
    );
    const visible = [...seen, ...own];
    const shown = await convert(() => hideTargets({ page, visible }));
    if ("failure" in shown) return unreadable(shown.failure);
    page = shown.result;
  }
  return { content: Buffer.from(page).toString(), contentUnreadable: false };
}

/** Those of the objects that the actor sees from a page in the place. */
async function selectVisible(
  client: PoolClient,
  placeId: string,
  targets: Target[],
  scope: ExportScope,
): Promise<Target[]> {
  // Without a title it was deleted for good.
  const titled: Target[] = (
    await selectTitles(client, placeId, targets)
  ).filter(({ title }) => title !== null);
  return scope === "own" ? titled : withoutPrivate(client, placeId, titled);
}

/**
 * Personal areas are no part of an export of the workspace, not even the own one, unless the page
 * itself lies there.
 */
async function withoutPrivate(
  client: PoolClient,
  placeId: string,
  titled: Target[],
): Promise<Target[]> {
  const found = await client.query<{ id: string }>(
    `SELECT p.id FROM page p
      WHERE p.id = ANY ($1::uuid[]) AND p.place_id <> $2 AND p.place_id IN (${PRIVATE_PLACES})
     UNION SELECT f.id FROM file f
      WHERE f.id = ANY ($1::uuid[]) AND f.place_id <> $2 AND f.place_id IN (${PRIVATE_PLACES})
     UNION SELECT b.id FROM board b
      WHERE b.id = ANY ($1::uuid[]) AND b.place_id <> $2 AND b.place_id IN (${PRIVATE_PLACES})
     UNION SELECT a.id FROM app.apps_on_page($2, $1::uuid[]) a WHERE a.is_private
     UNION SELECT t.id FROM task t
      WHERE t.id = ANY ($1::uuid[]) AND ${isPrivateTaskSql("t.id")}
        AND NOT EXISTS (SELECT 1 FROM task_project tp WHERE tp.task_id = t.id AND tp.project_id = $2)
     UNION SELECT pl.id FROM (${PRIVATE_PLACES}) pl WHERE pl.id = ANY ($1::uuid[]) AND pl.id <> $2`,
    [titled.map(({ id }) => id), placeId],
  );
  const isPrivate = new Set(found.rows.map(({ id }) => id));
  return titled.filter(({ id }) => !isPrivate.has(id.toLowerCase()));
}

/** Like renderPage, but it waits until the converter is free. */
export const renderForExport = (input: RenderInput) =>
  whenFree(() => renderPage(input));

export type PlacePage = {
  id: string;
  parentId: string | null;
  title: string;
  /** Names of the labels, in the order of the catalog. */
  labels: string[];
  /** Deprecated: name of the page type, see page-types.ts. */
  type: string;
  fields: NamedFieldValue[];
  review: ArchivedReview | null;
};

type ArchivedReview = { days: number | null; dueOn: string };

/** Without who is responsible: an export of pages names no people for it. */
const archivedReviewSql = `(SELECT json_build_object('days', r.days, 'dueOn', to_char(r.due_on, 'YYYY-MM-DD'))
   FROM page_review r WHERE r.page_id = p.id AND r.due_on IS NOT NULL)`;

/** Where a page lies, for its archive. Null unless it is one the actor sees in a project or teamspace. */
export async function locatePageForExport(
  actor: Actor,
  pageId: string,
): Promise<{ workspaceId: string; placeId: string; title: string } | null> {
  if (!UUID.test(pageId)) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      workspaceId: string;
      placeId: string;
      title: string;
    }>(
      `SELECT p.workspace_id AS "workspaceId", p.place_id AS "placeId", p.title
         FROM page p JOIN place pl ON pl.id = p.place_id
        WHERE p.id = $1 AND p.deleted_at IS NULL AND pl.kind IN ('project', 'teamspace')`,
      [pageId],
    );
    return rows[0] ?? null;
  });
}

/** All pages of a place that the actor sees, siblings in their order. */
export function listPlacePagesForExport(
  actor: Actor,
  placeId: string,
): Promise<PlacePage[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<Omit<PlacePage, "fields">>(
      `SELECT p.id, p.parent_id AS "parentId", p.title,
              ${typeSql("p.workspace_id", PAGE_LABEL_IDS, "name")} AS type,
              (SELECT COALESCE(json_agg(l.name ORDER BY l.position, l.id), '[]'::json)
                 FROM label l WHERE l.id = ANY (${PAGE_LABEL_IDS})) AS labels,
              ${archivedReviewSql} AS review
         FROM page p
        WHERE p.place_id = $1 AND p.deleted_at IS NULL
        ORDER BY p.position, p.id`,
      [placeId],
    );
    const values = await selectNamedValues(
      client,
      rows.map(({ id }) => id),
    );
    return rows.map((page) => ({ ...page, fields: values.get(page.id) ?? [] }));
  });
}

const BUSY_ATTEMPTS = 30;
const BUSY_PAUSE_MS = 1_000;

/** Nobody waits for the answer of an export, and it is too long to begin anew for this. */
async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (
        !(error instanceof ConversionError) ||
        error.code !== "conversion_busy" ||
        attempt === BUSY_ATTEMPTS
      ) {
        throw error;
      }
    }
    await pause(BUSY_PAUSE_MS);
  }
}

/** The result, or why this content cannot be converted: twice in a row, while others can. */
async function convert<T>(
  work: () => Promise<T>,
): Promise<{ result: T } | { failure: string }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return { result: await whenFree(work) };
    } catch (error) {
      if (
        !(error instanceof ConversionError) ||
        error.code === "conversion_busy"
      ) {
        throw error;
      }
      if (attempt < 2) continue;
      // Without a converter that works, no page would be readable.
      await whenFree(() => openPage(EMPTY_PAGE));
      return { failure: error.code };
    }
  }
}
const EMPTY_PAGE = { json: '{"formatVersion":1,"type":"doc"}' };

/**
 * The values of a version, an account with its name. Only the definition tells which value is one, so that of a field
 * the actor does not see stays an id.
 */
const EXPORTED_VALUES = `(
  SELECT COALESCE(json_object_agg(x.key, CASE WHEN u.id IS NULL THEN x.value
                    ELSE jsonb_build_object('id', u.id, 'name', u.name) END ORDER BY x.key), '{}'::json)
    FROM jsonb_each(v.field_values) x
    LEFT JOIN field_definition f ON f.id = x.key::uuid AND f.type = 'person'
    LEFT JOIN auth_user u ON f.id IS NOT NULL AND u.id::text = x.value #>> '{}')`;

/**
 * The versions of these pages without their contents, oldest first. Those whose history the actor
 * may not read must not be among them.
 */
export function listPageVersionsForExport(
  actor: Actor,
  pageIds: string[],
  input: EntryInput,
): Promise<
  EntryPage<
    Omit<PageVersion, "customFields"> & { customFields: ExportedFieldValues }
  >
> {
  return withActingAccount(actor, async (client) => {
    const { rows, next } = await selectEntries<
      PageVersion & { exportedFields: ExportedFieldValues }
    >(client, pageIds, input, {
      columns: `${VERSION_COLUMNS}, ${EXPORTED_VALUES} AS "exportedFields"`,
      from: `(SELECT * FROM page_version v WHERE ${VERSION_HAS_CONTENT} AND ${versionIsSeen("v")}) v`,
      ownerId: "v.page_id",
      key: [["v.number", "integer"]],
    });
    const items = rows.map((row) => {
      const { owner, number, title, labels, type, reason, name } = row;
      const { format, revision, actors, createdAt } = row;
      return {
        owner,
        entry: {
          ...{ number, title, labels, type, reason, name, format, revision },
          ...{ actors, createdAt, customFields: row.exportedFields },
        },
      };
    });
    return { items, next };
  });
}

/** The content of one of these versions, otherwise like readPageForExport. */
export async function readPageVersionForExport(
  actor: Actor,
  pageId: string,
  number: number,
  scope: ExportScope = "team",
): Promise<ExportedContent> {
  const stored = await withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{
      placeId: string;
      markdown: string | null;
      json: string | null;
    }>(
      `SELECT p.place_id AS "placeId", v.content AS markdown, v.blocks::text AS json
         FROM page_version v JOIN page p ON p.id = v.page_id
        WHERE v.page_id = $1 AND v.number = $2`,
      [pageId, number],
    );
    return rows[0];
  });
  if (!stored) throw new Error("A listed version cannot be read");
  const { json, markdown, placeId } = stored;
  return contentOf(
    actor,
    placeId,
    json === null ? { format: 0, pageId, markdown: markdown! } : { json },
    { page: pageId, version: number },
    scope,
  );
}
