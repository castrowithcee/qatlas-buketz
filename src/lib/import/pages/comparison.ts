import type { PoolClient } from "pg";
import {
  selectSelectableFields,
  type FieldValues,
  type SelectableField,
} from "@/lib/fields";
import { FILE_WITH_VERSION } from "@/lib/files/shown";
import { legacyLabelsSql, typeSql } from "@/lib/pages/page-types";
import { PAGE_FIELD_VALUES, PAGE_LABEL_IDS, isPageOf } from "@/lib/pages/read";
import type { PageLinks } from "./analyze";
import {
  compareFile,
  comparePage,
  hasNewLinks,
  isUnfilled,
  standingsOf,
  unresolvedLinks,
  type Difference,
  type Resolved,
  type Row,
  type Standing,
  type UnresolvedLink,
  type WrittenPage,
} from "./compare";
import {
  mapFields,
  wantedFields,
  type DroppedField,
  type SourceField,
} from "./fields";
import {
  PageImportFailure,
  whileCurrent,
  type ImportPlace,
  type PageImportJob,
} from "./job";
import { RESULT_LABELS_SQL, SOURCE_LABELS_SQL } from "./items";
import { resolveLabels, selectPageMapping } from "./mapping";
import { selectIssues } from "./resolve";
import type { PageImportKind } from "./rules";

/**
 * The pages and files of an import against what is in Qatlas One, in parts that each fit a transaction:
 * for the preview, and once more when the execution is over. It writes nothing.
 */

/** Pages and files per transaction. A page can have a link to every other one. */
const COMPARED = 50;

type Context = {
  parentId: string | null;
  keepOriginals: boolean;
  /** By the name in the source, null for one without a counterpart. */
  labels: ReadonlyMap<string, string | null>;
  /** Deprecated: for pages that would get none. */
  defaultLabel: string | null;
  /** Those that the pages of the place can get values of. */
  fields: SelectableField[];
  /** Whether the labels and the values of fields were decided before. */
  isDecided: boolean;
  standings: ReadonlyMap<number, Standing>;
  /** Pages and files of the collection by their key in a link. */
  numbers: ReadonlyMap<string, number>;
};

type StoredItem = {
  number: number;
  kind: PageImportKind;
  parent: number | null;
  title: string;
  sha256: string | null;
  sourceLabels: string[] | null;
  /** Those of the last preview, and its page type. */
  labels: string[] | null;
  type: string | null;
  sourceFields: SourceField[] | null;
  /** Likewise those of the last preview. */
  customFields: FieldValues | null;
  droppedFields: DroppedField[] | null;
  hasError: boolean;
  noteCount: number;
  links: PageLinks | null;
  written: WrittenPage | null;
};
export type CurrentObject = {
  id: string;
  title: string;
  version: number;
  labels: string[];
  customFields: FieldValues;
  /** Deprecated, see page-types.ts. */
  type: string | null;
  parentId: string | null;
  revision: number | null;
  sha256: string | null;
};

export type ComparedItem = {
  number: number;
  kind: PageImportKind;
  standing: Standing;
  /** Whether it lies below another page of the source. */
  isSubpage: boolean;
  objectId: string | null;
  /** Undefined for one that is not in Qatlas One, or in the trash. */
  current: CurrentObject | undefined;
  /** Those it gets, null for a file and when the source says nothing about them. */
  labels: string[] | null;
  /** The values it gets by field id, null for one to empty. Null when the source says nothing about any. */
  customFields: FieldValues | null;
  /** What of the values has no counterpart. */
  droppedFields: DroppedField[];
  changes: Difference[];
  /** Whether it is a page that still waits for the content of an interrupted import. */
  isUnfilled: boolean;
  openLinks: UnresolvedLink[];
  openLinkCount: number;
  /** Those of the open ones that lead to an issue. */
  issueLinkCount: number;
  /** Those of the open ones that were hidden from whoever exported the page. */
  hiddenLinkCount: number;
  /** All links of the page in the source, and those that lead to their target in Qatlas One. */
  links: { source: number; here: number };
  hasError: boolean;
  noteCount: number;
  /** A label it names has no counterpart. */
  isUnmapped: boolean;
};

const isIssue = (key: string) => key.startsWith("issue:");

/** Everything that all parts need. Null when the import no longer waits for this job. */
const prepare = (
  job: PageImportJob,
  isExecuted: boolean,
): Promise<Context | null> =>
  whileCurrent(job, async (client, place) => {
    const { importId } = job;
    const mapping = (await selectPageMapping(client, importId))!;
    const { active, decisions, parentId, keepOriginals } = mapping;
    let defaultLabel: string | null = null;
    if (!isExecuted) {
      // It may have been moved or deleted since it was chosen.
      if (
        parentId !== null &&
        !(await isPageOf(client, place.placeId, parentId))
      ) {
        throw new PageImportFailure("parent_missing");
      }
      const chosen = mapping.labelOf(mapping.defaultType);
      defaultLabel = active.find(({ id }) => id === chosen)?.id ?? null;
    }
    const { rows } = await client.query<
      Omit<Row, "known" | "isFolder"> & {
        knownId: string | null;
        trashed: boolean;
      }
    >(
      `SELECT t.number, t.kind, t.path, t.parent_number AS parent,
              t.error IS NOT NULL AS "hasError",
              COALESCE(o.page_id, o.file_id) AS "knownId",
              o.path IS NULL AND t.kind <> 'page'
                AND app.page_origin_is_taken($2, $3, t.kind, t.path) AS "isTaken",
              o.page_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM page p WHERE p.id = o.page_id) AS trashed
         FROM page_import_item t
         LEFT JOIN page_import_origin o
           ON o.place_id = $2 AND o.source = $3 AND o.kind = t.kind AND o.path = t.path
        WHERE t.import_id = $1 AND (t.kind <> 'original' OR $4)
        ORDER BY t.number`,
      [importId, place.placeId, place.source, keepOriginals],
    );
    const folders = new Set(rows.map(({ parent }) => parent));
    return {
      parentId,
      keepOriginals,
      labels: new Map(
        resolveLabels(
          mapping.labels.map(({ source }) => source),
          decisions,
          active,
        ).map(({ source, target }) => [source, target]),
      ),
      defaultLabel,
      fields: isExecuted ? [] : await selectSelectableFields(client, place),
      isDecided: isExecuted,
      standings: standingsOf(
        rows.map(({ knownId, trashed, ...row }) => ({
          ...row,
          isFolder: folders.has(row.number),
          known: knownId === null ? null : { id: knownId, trashed },
        })),
      ),
      numbers: new Map(
        rows
          .filter(({ kind }) => kind !== "original")
          .map(({ kind, path, number }) => [`${kind}:${path}`, number]),
      ),
    };
  });

const selectItems = async (
  client: PoolClient,
  importId: string,
  place: ImportPlace,
  after: number,
  keepOriginals: boolean,
) =>
  (
    await client.query<StoredItem>(
      `SELECT t.number, t.kind, t.parent_number AS parent, t.title, t.sha256,
              ${SOURCE_LABELS_SQL} AS "sourceLabels", ${RESULT_LABELS_SQL} AS labels,
              t.result->>'type' AS type, t.source_fields AS "sourceFields",
              t.result->'customFields' AS "customFields", t.result->'droppedFields' AS "droppedFields",
              t.error IS NOT NULL AS "hasError",
              COALESCE(jsonb_array_length(t.notes->'items')
                       + (t.notes->>'omitted')::integer, 0) AS "noteCount",
              t.links,
              CASE WHEN o.path IS NOT NULL THEN json_build_object(
                'title', o.title, 'parentId', o.parent_id,
                'labels', ARRAY(SELECT l.id FROM label l
                                 WHERE l.id = ANY (COALESCE(o.label_ids, ${legacyLabelsSql("o.type_id")}))
                                 ORDER BY l.id),
                'customFields', o.field_values,
                'revision', o.revision, 'sha256', o.sha256, 'links', o.links) END AS written
         FROM page_import_item t
         LEFT JOIN page_import_origin o
           ON o.place_id = $2 AND o.source = $3 AND o.kind = t.kind AND o.path = t.path
        WHERE t.import_id = $1 AND t.number > $4 AND (t.kind <> 'original' OR $5)
        ORDER BY t.number LIMIT ${COMPARED}`,
      [importId, place.placeId, place.source, after, keepOriginals],
    )
  ).rows;

/** Pages and files as they are now, by id. */
export async function selectCurrent(
  client: PoolClient,
  ids: string[],
): Promise<Map<string, CurrentObject>> {
  const pages = await client.query<CurrentObject>(
    `SELECT p.id, p.title, p.version, ${typeSql("p.workspace_id", PAGE_LABEL_IDS)} AS type, p.parent_id AS "parentId",
            ARRAY(SELECT x.label_id FROM page_label x WHERE x.page_id = p.id ORDER BY 1)::text[] AS labels,
            ${PAGE_FIELD_VALUES} AS "customFields",
            h.revision, NULL AS sha256
       FROM page p JOIN page_head h ON h.page_id = p.id WHERE p.id = ANY ($1::uuid[])`,
    [ids],
  );
  const files = await client.query<CurrentObject>(
    `SELECT f.id, v.name AS title, v.number AS version, NULL AS type, NULL AS "parentId",
            '{}'::text[] AS labels, '{}'::json AS "customFields",
            NULL::integer AS revision, v.sha256
       FROM ${FILE_WITH_VERSION} WHERE f.id = ANY ($1::uuid[])`,
    [ids],
  );
  return new Map([...pages.rows, ...files.rows].map((row) => [row.id, row]));
}

async function comparePart(
  client: PoolClient,
  place: ImportPlace,
  context: Context,
  items: StoredItem[],
): Promise<ComparedItem[]> {
  const { standings, numbers } = context;
  const idOf = (number: number) => {
    const standing = standings.get(number)!;
    return "id" in standing ? standing.id : null;
  };
  const current = await selectCurrent(
    client,
    items.flatMap(({ number }) => idOf(number) ?? []),
  );
  const issues = await selectIssues(
    client,
    place,
    items.flatMap(({ links }) => (links?.targets ?? []).map(({ key }) => key)),
  );
  const resolve = (key: string): Resolved => {
    if (isIssue(key)) return issues.get(key) ?? { reason: "no_task" };
    const standing = standings.get(numbers.get(key)!)!;
    return standing.state === "known"
      ? { id: standing.id }
      : { reason: standing.state };
  };

  return items.map((item): ComparedItem => {
    const { number, kind, links, written, hasError } = item;
    const { sourceLabels, sourceFields } = item;
    const standing = standings.get(number)!;
    const objectId = idOf(number);
    const now = objectId === null ? undefined : current.get(objectId);
    const labels =
      kind !== "page"
        ? null
        : context.isDecided
          ? item.labels
          : labelsFor(sourceLabels, context);
    const mapped =
      sourceFields && !context.isDecided
        ? mapFields(sourceFields, context.fields)
        : null;
    const customFields = mapped
      ? wantedFields(mapped, now?.customFields ?? {}, context.fields)
      : context.isDecided
        ? item.customFields
        : null;
    const above =
      item.parent === null ? undefined : standings.get(item.parent)!;
    let changes: Difference[] = [];
    if (standing.state === "known" && now && written) {
      changes =
        kind === "page"
          ? comparePage(
              {
                title: item.title,
                labels,
                customFields,
                sha256: item.sha256,
                parentId: above
                  ? "id" in above
                    ? above.id
                    : undefined
                  : // An archive may hold a part of a tree, and does not say where its top belongs.
                    place.format === "qatlas-one-page"
                    ? now.parentId
                    : context.parentId,
                hasNewLinks: hasNewLinks(
                  links?.targets ?? [],
                  written.links,
                  resolve,
                ),
              },
              now,
              written,
            )
          : compareFile(item, now, written);
    }
    const open = links ? unresolvedLinks(links, resolve) : null;
    const targets = links?.targets ?? [];
    const count = (counts: (key: string) => boolean) =>
      targets.reduce((n, link) => (counts(link.key) ? n + link.count : n), 0);
    return {
      number,
      kind,
      standing,
      isSubpage: item.parent !== null,
      objectId,
      current: now,
      labels,
      customFields,
      droppedFields:
        mapped?.dropped ??
        (context.isDecided ? item.droppedFields : null) ??
        [],
      changes,
      isUnfilled:
        kind === "page" &&
        !hasError &&
        now !== undefined &&
        written !== null &&
        isUnfilled(item, now, written),
      openLinks: open?.items ?? [],
      openLinkCount: open?.count ?? 0,
      issueLinkCount: count((key) => isIssue(key) && !("id" in resolve(key))),
      hiddenLinkCount: links?.hidden ?? 0,
      links: {
        source: (links?.openCount ?? 0) + count(() => true),
        here: now
          ? count((key) => {
              const target = resolve(key);
              return "id" in target && written?.links[key] === target.id;
            })
          : 0,
      },
      hasError,
      noteCount: item.noteCount,
      isUnmapped:
        sourceLabels?.some((name) => !context.labels.get(name)) ?? false,
    };
  });
}

/**
 * The labels of the names that have a counterpart. Null when the source says nothing: it names none that is known,
 * and does not say either that there are none.
 */
function labelsFor(
  names: string[] | null,
  { labels, defaultLabel }: Context,
): string[] | null {
  const found = (names ?? []).flatMap((name) => labels.get(name) ?? []);
  if (found.length > 0) return [...new Set(found)].sort();
  if (defaultLabel) return [defaultLabel];
  return names?.length === 0 ? [] : null;
}

/**
 * Gives the next items behind a number compared, none at the end. isExecuted: with the types that the
 * preview decided, whatever the catalog holds now. Null when the import no longer waits for this job.
 */
export async function startPageComparison(
  job: PageImportJob,
  isExecuted: boolean,
): Promise<
  | ((
      client: PoolClient,
      place: ImportPlace,
      after: number,
    ) => Promise<ComparedItem[]>)
  | null
> {
  const context = await prepare(job, isExecuted);
  return (
    context &&
    (async (client, place, after) =>
      comparePart(
        client,
        place,
        context,
        await selectItems(
          client,
          job.importId,
          place,
          after,
          context.keepOriginals,
        ),
      ))
  );
}
