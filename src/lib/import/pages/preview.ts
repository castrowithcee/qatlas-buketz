import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { typeSql } from "@/lib/pages/page-types";
import type { VersionConflict } from "@/lib/db/version";
import type { FieldValues } from "@/lib/fields/values";
import { UUID } from "@/lib/pages/read";
import { EXECUTION_SHOWN_SQL } from "../job";
import type { PreviewOutcome } from "../rules";
import type { ContentError, PageNotes } from "./analyze";
import type { Difference, UnresolvedLink } from "./compare";
import { startPageComparison, type ComparedItem } from "./comparison";
import type { DroppedField } from "./fields";
import {
  lockPageImport,
  selectPageImportState,
  type PageImportState,
} from "./index";
import {
  listPageItems,
  SOURCE_SQL,
  type PageItemPage,
  type PageItemQuery,
} from "./items";
import { enqueuePageImport, whileCurrent, type PageImportJob } from "./job";
import type { PageImportKind } from "./rules";

/**
 * The preview of an import: which pages and files it would create, which are there already and what
 * is different about them, and which links go nowhere. The worker makes it for the actor of the
 * import, in parts that each have a transaction of their own. It writes to the import and to nothing
 * else.
 */

export type RequestPagePreviewResult =
  | { status: "requested"; import: PageImportState }
  /** executed: also in part, and what was uploaded is gone. */
  | { status: "not_found" | "not_read" | "executing" | "executed" }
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
    const closed = await selectClosed(client, importId);
    if (closed) return { status: closed };
    // The new time also raises the version for a request while one is being made.
    await client.query(
      `UPDATE page_import
          SET status = 'previewing', summary = NULL, error_code = NULL,
              expires_at = now() + interval '7 days'
        WHERE id = $1`,
      [importId],
    );
    const state = await selectPageImportState(client, importId);
    await enqueuePageImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}

/** Why the import takes no mapping and no preview, null when it does. */
export async function selectClosed(
  client: PoolClient,
  importId: string,
): Promise<"not_read" | "executing" | "executed" | null> {
  const { rows } = await client.query<{
    closed: "not_read" | "executing" | "executed" | null;
  }>(
    `SELECT CASE WHEN i.page_count IS NULL THEN 'not_read'
                 WHEN i.status = 'executing' THEN 'executing'
                 WHEN ${EXECUTION_SHOWN_SQL} THEN 'executed' END AS closed
       FROM page_import i WHERE i.id = $1`,
    [importId],
  );
  return rows[0]!.closed;
}

type Outcomes = Record<PreviewOutcome, number>;
export type PageImportSummary = {
  pages: Outcomes;
  /** With the originals, if they are kept. */
  files: Outcomes;
  /** Of the different ones, those that somebody changed in Buketz. */
  changedInBuketz: number;
  /** Of the different ones, empty pages of an interrupted import that get their content anyway. */
  unfilled: number;
  /** Links that stay as they are, to issues without a task included. */
  openLinks: number;
  /** Of those, the ones to issues. They still lead to their address. */
  issueLinks: number;
  /** Of openLinks, those that were hidden from whoever exported the pages. */
  hiddenLinks: number;
  notes: number;
  /** Pages and files with a content that cannot be taken over. */
  errors: number;
  /** Pages with a label without a counterpart. */
  unmappedTypes: number;
  /** Pages with a value of a field without a counterpart. Missing in a preview from before pages had any. */
  unmappedFields?: number;
};

/** What the preview says about one page or file. */
type Result = {
  objectId: string | null;
  /** The labels it gets, null for a file and when the source says nothing about them. */
  labels: string[] | null;
  /**
   * The values that it gets, or that are to change, by field id, null for one to empty. Null for a file and when the
   * source says nothing about any.
   */
  customFields: FieldValues | null;
  droppedFields: DroppedField[];
  changes: Difference[];
  /** An empty page of an interrupted import, which gets its content without being overwritten. */
  isUnfilled: boolean;
  openLinks: UnresolvedLink[];
  openLinkCount: number;
  /** Why one without an error of its own does not come. */
  blockedBy: "parent_trashed" | "parent_missing" | "unavailable" | null;
};
/** For the execution, which only overwrites a page that still lies where it was. */
type StoredResult = Result & { parentId: string | null };
export type PagePreviewItem = {
  /** From 1: the pages, every parent before its children, then the files. */
  number: number;
  kind: PageImportKind;
  path: string;
  /** Number of the page above, null at the top of the import. */
  parent: number | null;
  title: string;
  /** As the source calls them. */
  sourceLabels: string[];
  /** Deprecated, see sourceLabels: the first of them. */
  sourceType: string | null;
  /** Deprecated, see labels: the page type that stands for them. */
  type: string | null;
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

function outcomeOf({
  standing,
  current,
  hasError,
  changes,
}: ComparedItem): PreviewOutcome {
  if (standing.state === "invalid" || standing.state === "new") {
    return standing.state;
  }
  // Without the object it came into the trash since the start.
  if (standing.state === "trashed" || !current) return "trashed";
  if (hasError) return "invalid";
  return changes.length > 0 ? "different" : "same";
}

function resultOf(item: ComparedItem): StoredResult {
  const { standing, objectId, labels, changes, openLinks, openLinkCount } =
    item;
  return {
    objectId,
    labels,
    customFields: item.customFields,
    droppedFields: item.droppedFields,
    changes,
    isUnfilled: item.isUnfilled,
    openLinks,
    openLinkCount,
    blockedBy:
      standing.state === "invalid" && standing.because !== "error"
        ? standing.because
        : null,
    parentId: item.current?.parentId ?? null,
  };
}

export async function makePagePreview(job: PageImportJob): Promise<void> {
  const compareNext = await startPageComparison(job, false);
  if (!compareNext) return;
  const summary: PageImportSummary = {
    pages: noOutcomes(),
    files: noOutcomes(),
    changedInBuketz: 0,
    unfilled: 0,
    openLinks: 0,
    issueLinks: 0,
    hiddenLinks: 0,
    notes: 0,
    errors: 0,
    unmappedTypes: 0,
  };
  let unmappedFields = 0;
  for (let done = 0; ;) {
    const items = await whileCurrent(job, async (client, place) => {
      const compared = await compareNext(client, place, done);
      await client.query(
        `UPDATE page_import_item i
            SET outcome = r.outcome, object_version = r.version,
                -- With the deprecated type that stands for the labels.
                result = r.result || jsonb_build_object('type', CASE WHEN i.kind = 'page' THEN ${typeSql(
                  "i.workspace_id",
                  `ARRAY(SELECT x.id::uuid FROM jsonb_array_elements_text(
                     CASE WHEN jsonb_typeof(r.result->'labels') = 'array' THEN r.result->'labels' ELSE '[]' END) x (id))`,
                )} END),
                object_revision = r.revision, step = 'object', executed = NULL, problems = '[]',
                overwrite = false, comparison = NULL
           FROM jsonb_to_recordset($2::jsonb)
             AS r (number integer, outcome text, version integer, revision integer, result jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [
          job.importId,
          JSON.stringify(
            compared.map((item) => ({
              number: item.number,
              outcome: outcomeOf(item),
              version: item.current?.version ?? null,
              revision: item.current?.revision ?? null,
              result: resultOf(item),
            })),
          ),
        ],
      );
      return compared;
    });
    if (!items) return;
    if (items.length === 0) break;
    done = items.at(-1)!.number;
    for (const item of items) {
      summary[item.kind === "page" ? "pages" : "files"][outcomeOf(item)]++;
      if (item.changes.some(({ changedInBuketz }) => changedInBuketz)) {
        summary.changedInBuketz++;
      }
      if (item.isUnfilled) summary.unfilled++;
      summary.openLinks += item.openLinkCount;
      summary.issueLinks += item.issueLinkCount;
      summary.hiddenLinks += item.hiddenLinkCount;
      summary.notes += item.noteCount;
      if (item.hasError) summary.errors++;
      if (item.isUnmapped) summary.unmappedTypes++;
      if (item.droppedFields.length > 0) unmappedFields++;
    }
  }
  await whileCurrent(job, (client) =>
    client.query(
      "UPDATE page_import SET status = 'previewed', summary = $2 WHERE id = $1",
      [job.importId, JSON.stringify({ ...summary, unmappedFields })],
    ),
  );
}

const ITEM_SQL: Record<PagePreviewField, string> = {
  ...SOURCE_SQL,
  outcome: "t.outcome",
  objectId: "t.result->'objectId'",
  changes: "t.result->'changes'",
  isUnfilled: "t.result->'isUnfilled'",
  changedInBuketz: `CASE WHEN t.outcome = 'different'
    THEN jsonb_path_exists(t.result, '$.changes[*] ? (@.changedInBuketz == true)') END`,
  openLinks: "t.result->'openLinks'",
  openLinkCount: "t.result->'openLinkCount'",
  blockedBy: "t.result->'blockedBy'",
};
/** What makes an entry worth a look, by a SQL condition. */
const FINDING_SQL = {
  links: "(t.result->>'openLinkCount')::integer > 0",
  notes: "t.notes IS NOT NULL AND jsonb_array_length(t.notes->'items') > 0",
  error: "t.error IS NOT NULL",
  changedInBuketz: `COALESCE(${ITEM_SQL.changedInBuketz}, false)`,
};
export type PagePreviewFinding = keyof typeof FINDING_SQL;

/** The pages and files of a complete preview in the order of their numbers. */
export const listPagePreview = (
  actor: Actor,
  importId: string,
  input: PageItemQuery & {
    kind?: PageImportKind;
    outcome?: PreviewOutcome;
    /** Only those with such a finding. */
    finding?: PagePreviewFinding;
    fields: readonly PagePreviewField[];
  },
): Promise<PageItemPage<Partial<PagePreviewItem>>> =>
  listPageItems(actor, importId, input, {
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: "i.status = 'previewed'",
    filters: [
      { by: "t.kind", value: input.kind },
      { by: "t.outcome", value: input.outcome },
      {
        by: input.finding ? `(${FINDING_SQL[input.finding]})::text` : "",
        value: input.finding && "true",
      },
    ],
  });
