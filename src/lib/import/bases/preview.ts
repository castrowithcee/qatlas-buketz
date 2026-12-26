import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { UUID } from "@/lib/bases/entry";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import {
  listItems,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
} from "../job";
import { selectBaseClosed } from "./assign";
import { countExceptions, type Difference, type Exception } from "./compare";
import { startBaseComparison } from "./comparison";
import { countFiles, selectKnownFiles, type FileCounts } from "./files";
import type { SourceValue } from "./format";
import { countNewViews } from "./take-views";
import {
  lockBaseImport,
  selectBaseImportState,
  type BaseImportState,
} from "./index";
import { enqueueBaseImport, whileCurrent, type ImportBase } from "./job";
import { toObject } from "./plan";
import {
  BASE_PREVIEW_OUTCOMES,
  type BaseMappingAction,
  type BasePreviewOutcome,
} from "./rules";

/**
 * The preview of an import: which tables, fields, options and entries it would create, which are
 * there already and what is different about them, and what cannot come. The worker makes it for the
 * actor of the import, in parts that each have a transaction of their own. It writes to the import
 * and to nothing else.
 */

export type RequestBasePreviewResult =
  | { status: "requested"; import: BaseImportState }
  | { status: "not_found" | "not_read" | "closed" }
  | VersionConflict;

/** Lets the worker make the preview, also again for one that got stuck. */
export async function requestBasePreview(
  actor: Actor,
  importId: string,
  version: number,
): Promise<RequestBasePreviewResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockBaseImport(client, importId, version);
    if (refused) return refused;
    const closed = await selectBaseClosed(client, importId);
    if (closed) return { status: closed };
    // The new time also raises the version for a request while one is being made.
    await client.query(
      `UPDATE base_import
          SET status = 'previewing', summary = NULL, objects = NULL, error_code = NULL, error = NULL,
              previewed_at = now(), expires_at = now() + interval '7 days'
        WHERE id = $1`,
      [importId],
    );
    const state = await selectBaseImportState(client, importId);
    await enqueueBaseImport(client, actor, state);
    return { status: "requested" as const, import: state };
  });
}

type Outcomes = Record<BasePreviewOutcome, number>;
export type BaseImportSummary = Outcomes & {
  /** Values, links and descriptions that would not come, over all entries. */
  exceptions: number;
  newTables: number;
  newFields: number;
  newOptions: number;
  /** Not in the previews of earlier releases. */
  newViews?: number;
  /** Of the files that come with the entries or belong to the base of the source, each once. */
  files: FileCounts;
  /** Whether the import adds a table, a field or an option, which only a manager of the base may. */
  needsManage: boolean;
  /** In the order of the source, with the entries by outcome. */
  tables: (Outcomes & {
    /** Id in the source. */
    table: string;
    name: string;
    action: BaseMappingAction;
    target: string | null;
    exceptions: number;
  })[];
};

const noOutcomes = () =>
  Object.fromEntries(
    BASE_PREVIEW_OUTCOMES.map((outcome) => [outcome, 0]),
  ) as Outcomes;

/** What the preview says about one entry. */
type Result = {
  entryId: string | null;
  changes: Difference[];
  exceptions: Exception[];
};
export type BasePreviewItem = {
  /** From 1, in the order of the source. */
  number: number;
  /** Ids in the source. */
  table: string;
  id: string;
  /** What the first field says. */
  title: string;
  outcome: BasePreviewOutcome;
  /** As uploaded, by the id of the field. */
  values: Record<string, SourceValue>;
} & Result;
export type BasePreviewField = keyof BasePreviewItem;

export async function makeBasePreview(job: ImportJob): Promise<void> {
  const comparison = await startBaseComparison(job);
  if (!comparison) return;
  const { plan, structure, namedFiles, next } = comparison;
  const created = (kind: string) =>
    plan.entries.filter((e) => e.kind === kind && e.action === "new").length;
  const summary: Omit<BaseImportSummary, "files"> = {
    ...noOutcomes(),
    exceptions: 0,
    newTables: created("table"),
    newFields: created("field"),
    newOptions: created("option"),
    needsManage: false,
    tables: [],
  };
  summary.needsManage =
    summary.newTables + summary.newFields + summary.newOptions > 0;
  const tables = new Map(
    [...plan.tables.values()].map(({ source, entry }) => [
      source.id,
      {
        table: source.id,
        name: source.name,
        action: entry.action,
        target: entry.target,
        ...noOutcomes(),
        exceptions: 0,
      },
    ]),
  );
  for (let done = 0; ;) {
    const items = await whileCurrent(job, async (client, base) => {
      const compared = await next(client, base, done);
      await client.query(
        `UPDATE base_import_item i
            SET outcome = r.outcome, result = r.result, entry_version = r.version,
                step = 'entry', executed = NULL, problems = '[]', overwrite = false, comparison = NULL
           FROM jsonb_to_recordset($2::jsonb)
             AS r (number integer, outcome text, version integer, result jsonb)
          WHERE i.import_id = $1 AND i.number = r.number`,
        [
          job.importId,
          JSON.stringify(
            compared.map((item) => ({
              number: item.number,
              outcome: item.outcome,
              version: item.version,
              result: {
                entryId: item.entryId,
                changes: item.changes,
                exceptions: item.exceptions,
              } satisfies Result,
            })),
          ),
        ],
      );
      return compared;
    });
    if (!items) return;
    if (items.length === 0) break;
    done = items.at(-1)!.number;
    for (const { table, outcome, exceptions } of items) {
      for (const total of [summary, tables.get(table)!]) {
        total[outcome] += 1;
        total.exceptions += countExceptions(exceptions);
      }
    }
  }
  summary.tables = [...tables.values()];
  await whileCurrent(job, async (client, base) => {
    const { counts } = await countFiles(client, base, structure, namedFiles);
    if (structure.folders) await rememberVersions(client, base, job.importId);
    await client.query(
      "UPDATE base_import SET status = 'previewed', summary = $2, objects = $3 WHERE id = $1",
      [
        job.importId,
        JSON.stringify({
          ...summary,
          newViews: await countNewViews(client, base, comparison),
          files: counts,
        } satisfies BaseImportSummary),
        JSON.stringify(plan.entries.map(toObject)),
      ],
    );
  });
}

/** Of the files that an earlier import made, to tell later what somebody changed since then. */
async function rememberVersions(
  client: PoolClient,
  base: ImportBase,
  importId: string,
): Promise<void> {
  const known = await selectKnownFiles(client, base);
  await client.query(
    `UPDATE base_import_content c SET overwrite = false, file_version = x.version
       FROM (SELECT w.storage_key, r.version
               FROM base_import_content w
               LEFT JOIN jsonb_to_recordset($2::jsonb) AS r (id text, version integer) ON r.id = w.origin_id
              WHERE w.import_id = $1 AND w.origin_id IS NOT NULL) x
      WHERE c.storage_key = x.storage_key`,
    [
      importId,
      JSON.stringify(
        Array.from(known, ([id, { version }]) => ({ id, version })),
      ),
    ],
  );
}

const ITEM_SQL: Record<BasePreviewField, string> = {
  number: "t.number",
  table: "t.origin_table",
  id: "t.origin_id",
  title: "t.title",
  outcome: "t.outcome",
  values: "t.data->'values'",
  entryId: "t.result->'entryId'",
  changes: "t.result->'changes'",
  exceptions: "t.result->'exceptions'",
};

/** The entries of a complete preview in the order of the source. */
export const listBasePreview = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    /** Id of a table in the source. */
    table?: string;
    outcome?: BasePreviewOutcome;
    /** Only entries of which something does not come. */
    withExceptions?: boolean;
    fields: readonly BasePreviewField[];
  },
): Promise<ItemPage<Partial<BasePreviewItem>>> =>
  listItems(actor, importId, input, {
    table: "base_import",
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: "i.status = 'previewed'",
    filters: [
      { by: "t.origin_table", value: input.table },
      { by: "t.outcome", value: input.outcome },
      {
        by: "(jsonb_array_length(t.result->'exceptions') > 0)::text",
        value: input.withExceptions ? "true" : undefined,
      },
    ],
  });
