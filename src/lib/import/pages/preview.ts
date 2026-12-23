import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { FILE_WITH_VERSION } from "@/lib/files/shown";
import { UUID, isPageOf } from "@/lib/pages/read";
import type { ContentError, PageLinks, PageNotes } from "./analyze";
import {
  compareFile,
  comparePage,
  hasNewLinks,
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
  lockPageImport,
  selectPageImportState,
  type PageImportState,
} from "./index";
import {
  enqueuePageImport,
  PageImportFailure,
  whileCurrent,
  type ImportPlace,
  type PageImportJob,
} from "./job";
import { resolveTypes, selectPageMapping } from "./mapping";
import type { PreviewOutcome } from "../rules";
import type { PageImportKind } from "./rules";

/**
 * The preview of an import: which pages and files it would create, which are there already and what
 * is different about them, and which links go nowhere. The worker makes it for the actor of the
 * import, in parts that each have a transaction of their own. It writes to the import and to nothing
 * else.
 */

/** Pages and files per transaction. A page can have a link to every other one. */
const COMPARED = 50;

export type RequestPagePreviewResult =
  | { status: "requested"; import: PageImportState }
  | { status: "not_found" | "not_read" | "executing" }
  | VersionConflict;

/** Lets the worker make the preview, also again for one that got stuck. */
export async function requestPagePreview(
  actor: Actor,
  importId: string,
  version: number,
): Promise<RequestPagePreviewResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockPageImport(client, importId, version);
    if (refused) return refused;
    const { rows } = await client.query<{ isRead: boolean }>(
      `SELECT page_count IS NOT NULL AS "isRead" FROM page_import WHERE id = $1`,
      [importId],
    );
    if (!rows[0]!.isRead) return { status: "not_read" as const };
    // The new time also raises the version for a request while one is being made.
    const changed = await client.query(
      `UPDATE page_import
          SET status = 'previewing', summary = NULL, error_code = NULL,
              expires_at = now() + interval '7 days'
        WHERE id = $1 AND status <> 'executing'`,
      [importId],
    );
    if (!changed.rowCount) return { status: "executing" as const };
    const state = await selectPageImportState(client, importId);
    await enqueuePageImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}

type Outcomes = Record<PreviewOutcome, number>;
export type PageImportSummary = {
  pages: Outcomes;
  /** With the originals, if they are kept. */
  files: Outcomes;
  /** Of the different ones, those that somebody changed in Buketz. */
  changedInBuketz: number;
  /** Links that stay as text. */
  openLinks: number;
  notes: number;
  /** Pages and files with a content that cannot be taken over. */
  errors: number;
  /** Pages whose type has no counterpart. */
  unmappedTypes: number;
};

/** What the preview says about one page or file. */
type Result = {
  objectId: string | null;
  /** The page type it gets, null for a file. */
  type: string | null;
  changes: Difference[];
  openLinks: UnresolvedLink[];
  openLinkCount: number;
  /** Why a page without an error of its own does not come. */
  blockedBy: "parent_trashed" | "parent_missing" | null;
};
export type PagePreviewItem = {
  /** From 1: the pages, every parent before its children, then the files. */
  number: number;
  kind: PageImportKind;
  path: string;
  /** Number of the page above, null at the top of the import. */
  parent: number | null;
  title: string;
  /** As the source calls it. */
  sourceType: string | null;
  outcome: PreviewOutcome;
  /** Null unless it is different. */
  changedInBuketz: boolean | null;
  error: ContentError | null;
  notes: PageNotes["items"];
  noteCount: number;
} & Result;
export type PagePreviewField = keyof PagePreviewItem;

const noOutcomes = (): Outcomes => ({
  new: 0,
  same: 0,
  different: 0,
  trashed: 0,
  invalid: 0,
});

type Context = {
  parentId: string | null;
  keepOriginals: boolean;
  /** By the name in the source, null for one without a counterpart. */
  types: ReadonlyMap<string, string | null>;
  defaultType: string;
  standings: ReadonlyMap<number, Standing>;
  /** Pages and files of the collection by their key in a link. */
  numbers: ReadonlyMap<string, number>;
};

/** Everything that all parts need. Null when the import no longer waits for this job. */
const prepare = (job: PageImportJob): Promise<Context | null> =>
  whileCurrent(job, async (client, place) => {
    const { importId } = job;
    const mapping = (await selectPageMapping(client, importId))!;
    const { active, types, decisions, parentId, keepOriginals } = mapping;
    // It may have been moved or deleted since it was chosen.
    if (
      parentId !== null &&
      !(await isPageOf(client, place.placeId, parentId))
    ) {
      throw new PageImportFailure("parent_missing");
    }
    const defaultType =
      active.find(({ id }) => id === mapping.defaultType) ?? active[0];
    if (!defaultType) throw new PageImportFailure("no_page_type");
    const { rows } = await client.query<
      Omit<Row, "known" | "isFolder"> & {
        knownId: string | null;
        trashed: boolean;
      }
    >(
      `SELECT t.number, t.kind, t.path, t.parent_number AS parent,
              t.error IS NOT NULL AS "hasError",
              COALESCE(o.page_id, o.file_id) AS "knownId",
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
      types: new Map(
        resolveTypes(
          types.map(({ source }) => source),
          decisions,
          active,
        ).map(({ source, target }) => [source, target]),
      ),
      defaultType: defaultType.id,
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

type StoredItem = {
  number: number;
  kind: PageImportKind;
  parent: number | null;
  title: string;
  sha256: string | null;
  sourceType: string | null;
  hasError: boolean;
  noteCount: number;
  links: PageLinks | null;
  written: WrittenPage | null;
};
type CurrentObject = {
  id: string;
  title: string;
  version: number;
  type: string | null;
  parentId: string | null;
  revision: number | null;
  sha256: string | null;
};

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
              t.source_type AS "sourceType", t.error IS NOT NULL AS "hasError",
              COALESCE(jsonb_array_length(t.notes->'items')
                       + (t.notes->>'omitted')::integer, 0) AS "noteCount",
              t.links,
              CASE WHEN o.path IS NOT NULL THEN json_build_object(
                'title', o.title, 'type', o.type_id, 'parentId', o.parent_id,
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
async function selectCurrent(
  client: PoolClient,
  ids: string[],
): Promise<Map<string, CurrentObject>> {
  const pages = await client.query<CurrentObject>(
    `SELECT p.id, p.title, p.version, p.type_id AS type, p.parent_id AS "parentId",
            h.revision, NULL AS sha256
       FROM page p JOIN page_head h ON h.page_id = p.id WHERE p.id = ANY ($1::uuid[])`,
    [ids],
  );
  const files = await client.query<CurrentObject>(
    `SELECT f.id, v.name AS title, v.number AS version, NULL AS type, NULL AS "parentId",
            NULL::integer AS revision, v.sha256
       FROM ${FILE_WITH_VERSION} WHERE f.id = ANY ($1::uuid[])`,
    [ids],
  );
  return new Map([...pages.rows, ...files.rows].map((row) => [row.id, row]));
}

/** An issue as an import of tasks names it: github:owner/repository and issue-12, or only 12. */
const parseIssue = (key: string) => {
  const at = key.lastIndexOf("#");
  return { source: key.slice("issue:".length, at), number: key.slice(at + 1) };
};

/**
 * The tasks of the place that came from these issues, as far as the actor sees them. One that is
 * hidden or in the trash is like one that does not exist.
 */
async function selectIssues(
  client: PoolClient,
  place: ImportPlace,
  keys: string[],
): Promise<Map<string, Resolved>> {
  if (keys.length === 0) return new Map();
  const issues = keys.map(parseIssue);
  // The source writes owner and repository in any case.
  const { rows } = await client.query<{ key: string; tasks: string[] }>(
    `SELECT k.key, array_agg(DISTINCT t.id::text) AS tasks
       FROM unnest($2::text[], $3::text[], $4::text[]) AS k (key, source, number)
       JOIN task_origin o ON lower(o.source) = k.source
        AND lower(o.origin_id) IN (k.number, 'issue-' || k.number)
       JOIN task t ON t.id = o.task_id AND t.deleted_at IS NULL
      WHERE o.project_id = $1 AND o.kind = 'task'
      GROUP BY k.key`,
    [
      place.placeId,
      keys,
      issues.map(({ source }) => source),
      issues.map(({ number }) => number),
    ],
  );
  return new Map(
    rows.map(({ key, tasks }) => [
      key,
      tasks.length === 1 ? { id: tasks[0]! } : { reason: "ambiguous" },
    ]),
  );
}

function outcomeOf(
  standing: Standing,
  current: CurrentObject | undefined,
  hasError: boolean,
  changes: Difference[],
): PreviewOutcome {
  if (standing.state === "invalid" || standing.state === "new") {
    return standing.state;
  }
  // Without the object it came into the trash since the start.
  if (standing.state === "trashed" || !current) return "trashed";
  if (hasError) return "invalid";
  return changes.length > 0 ? "different" : "same";
}

async function comparePart(
  client: PoolClient,
  place: ImportPlace,
  context: Context,
  items: StoredItem[],
) {
  const { standings, numbers } = context;
  const idOf = (number: number) => {
    const standing = standings.get(number)!;
    return "id" in standing ? standing.id : null;
  };
  const current = await selectCurrent(
    client,
    items.flatMap(({ number }) => idOf(number) ?? []),
  );
  const issues = await selectIssues(client, place, [
    ...new Set(
      items.flatMap(({ links }) =>
        (links?.targets ?? [])
          .map(({ key }) => key)
          .filter((key) => key.startsWith("issue:")),
      ),
    ),
  ]);
  const resolve = (key: string): Resolved => {
    if (key.startsWith("issue:")) return issues.get(key) ?? { reason: "dead" };
    const standing = standings.get(numbers.get(key)!)!;
    return standing.state === "known"
      ? { id: standing.id }
      : { reason: standing.state };
  };

  return items.map((item) => {
    const { number, kind, links, written, hasError, sourceType } = item;
    const standing = standings.get(number)!;
    const objectId = idOf(number);
    const now = objectId === null ? undefined : current.get(objectId);
    const mapped = sourceType === null ? null : context.types.get(sourceType);
    const type = kind === "page" ? (mapped ?? context.defaultType) : null;
    const above =
      item.parent === null ? undefined : standings.get(item.parent)!;
    let changes: Difference[] = [];
    if (standing.state === "known" && now && written) {
      changes =
        kind === "page"
          ? comparePage(
              {
                title: item.title,
                type: type!,
                sha256: item.sha256,
                parentId: above
                  ? "id" in above
                    ? above.id
                    : undefined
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
    const result: Result = {
      objectId,
      type,
      changes,
      openLinks: open?.items ?? [],
      openLinkCount: open?.count ?? 0,
      blockedBy:
        standing.state === "invalid" && standing.because !== "error"
          ? standing.because
          : null,
    };
    return {
      number,
      kind,
      outcome: outcomeOf(standing, now, hasError, changes),
      version: now?.version ?? null,
      revision: now?.revision ?? null,
      result,
      hasError,
      noteCount: item.noteCount,
      isUnmapped: sourceType !== null && !mapped,
    };
  });
}

export async function makePagePreview(job: PageImportJob): Promise<void> {
  const context = await prepare(job);
  if (!context) return;
  const summary: PageImportSummary = {
    pages: noOutcomes(),
    files: noOutcomes(),
    changedInBuketz: 0,
    openLinks: 0,
    notes: 0,
    errors: 0,
    unmappedTypes: 0,
  };
  for (let done = 0; ;) {
    const items = await whileCurrent(job, async (client, place) => {
      const compared = await comparePart(
        client,
        place,
        context,
        await selectItems(
          client,
          job.importId,
          place,
          done,
          context.keepOriginals,
        ),
      );
      await client.query(
        `UPDATE page_import_item i
            SET outcome = r.outcome, result = r.result, object_version = r.version,
                object_revision = r.revision, step = 'object', executed = NULL, problems = '[]',
                overwrite = false, comparison = NULL
           FROM jsonb_to_recordset($2::jsonb)
             AS r (number integer, outcome text, version integer, revision integer, result jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [job.importId, JSON.stringify(compared)],
      );
      return compared;
    });
    if (!items) return;
    if (items.length === 0) break;
    done = items.at(-1)!.number;
    for (const { kind, outcome, result, ...item } of items) {
      summary[kind === "page" ? "pages" : "files"][outcome]++;
      if (result.changes.some(({ changedInBuketz }) => changedInBuketz)) {
        summary.changedInBuketz++;
      }
      summary.openLinks += result.openLinkCount;
      summary.notes += item.noteCount;
      if (item.hasError) summary.errors++;
      if (item.isUnmapped) summary.unmappedTypes++;
    }
  }
  await whileCurrent(job, (client) =>
    client.query(
      "UPDATE page_import SET status = 'previewed', summary = $2 WHERE id = $1",
      [job.importId, JSON.stringify(summary)],
    ),
  );
}

const ITEM_SQL: Record<PagePreviewField, string> = {
  number: "t.number",
  kind: "t.kind",
  path: "t.path",
  parent: "t.parent_number",
  title: "t.title",
  sourceType: "t.source_type",
  outcome: "t.outcome",
  objectId: "t.result->'objectId'",
  type: "t.result->'type'",
  changes: "t.result->'changes'",
  changedInBuketz: `CASE WHEN t.outcome = 'different'
    THEN jsonb_path_exists(t.result, '$.changes[*] ? (@.changedInBuketz == true)') END`,
  openLinks: "t.result->'openLinks'",
  openLinkCount: "t.result->'openLinkCount'",
  blockedBy: "t.result->'blockedBy'",
  error: "t.error",
  notes: "COALESCE(t.notes->'items', '[]'::jsonb)",
  noteCount:
    "COALESCE(jsonb_array_length(t.notes->'items') + (t.notes->>'omitted')::integer, 0)",
};
/** What makes an entry worth a look, by a SQL condition. */
const FINDING_SQL = {
  links: "(t.result->>'openLinkCount')::integer > 0",
  notes: "t.notes IS NOT NULL AND jsonb_array_length(t.notes->'items') > 0",
  error: "t.error IS NOT NULL",
  changedInBuketz: `COALESCE(${ITEM_SQL.changedInBuketz}, false)`,
};
export type PagePreviewFinding = keyof typeof FINDING_SQL;

export type PagePreviewPage =
  | {
      status: "ok";
      items: Partial<PagePreviewItem>[];
      /** Number of the last entry of the page, null on the last page. */
      next: number | null;
      /** Of the import. */
      version: number;
    }
  | { status: "not_found" | "not_shown" };

/** The pages and files of a complete preview in the order of their numbers. */
export async function listPagePreview(
  actor: Actor,
  importId: string,
  input: {
    limit: number;
    /** Number of the last entry of the page before. */
    after: number | null;
    kind?: PageImportKind;
    outcome?: PreviewOutcome;
    /** Only those with such a finding. */
    finding?: PagePreviewFinding;
    fields: readonly PagePreviewField[];
  },
): Promise<PagePreviewPage> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const fields = input.fields
      .map((field) => `${ITEM_SQL[field]} AS "${field}"`)
      .join(", ");
    // One statement, so that the entries belong to the state whose version is told. One extra row
    // tells whether another page follows.
    const { rows } = await client.query<{
      isShown: boolean;
      version: number;
      numbers: number[] | null;
      items: Partial<PagePreviewItem>[] | null;
    }>(
      `SELECT i.status = 'previewed' AS "isShown", i.version, p.numbers, p.items
         FROM page_import i CROSS JOIN LATERAL (
           SELECT array_agg(x.number ORDER BY x.number) AS numbers,
                  json_agg(x.json ORDER BY x.number) AS items
             FROM (SELECT t.number, (SELECT row_to_json(f) FROM (SELECT ${fields}) f) AS json
                     FROM page_import_item t
                    WHERE t.import_id = i.id AND i.status = 'previewed'
                      AND (t.kind <> 'original' OR i.keep_originals)
                      AND t.number > $2
                      AND ($3::text IS NULL OR t.kind = $3)
                      AND ($4::text IS NULL OR t.outcome = $4)
                      ${input.finding ? `AND ${FINDING_SQL[input.finding]}` : ""}
                    ORDER BY t.number LIMIT $5) x) p
        WHERE i.id = $1`,
      [
        importId,
        input.after ?? 0,
        input.kind ?? null,
        input.outcome ?? null,
        input.limit + 1,
      ],
    );
    const found = rows[0];
    if (!found) return { status: "not_found" as const };
    if (!found.isShown) return { status: "not_shown" as const };
    const items = (found.items ?? []).slice(0, input.limit);
    const isLast = (found.items?.length ?? 0) <= input.limit;
    return {
      status: "ok" as const,
      items,
      next: isLast ? null : found.numbers![items.length - 1]!,
      version: found.version,
    };
  });
}
