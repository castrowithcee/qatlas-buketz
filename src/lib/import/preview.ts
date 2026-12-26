import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { enqueue } from "@/lib/jobs";
import type { Difference, UnmappedValue } from "./compare";
import { startComparison, type ComparedItem } from "./comparison";
import {
  lockImport,
  selectImportState,
  type ImportState,
  type ImportSummary,
} from "./index";
import {
  listItems,
  whileCurrent,
  type ImportJob,
  type ItemPage,
  type ItemQuery,
} from "./job";
import type { LinkError } from "./links";
import type { PreviewOutcome } from "./rules";

/**
 * The preview of an import: what it would create and change, and what it cannot. The worker makes
 * it for the actor of the import, in parts that each have a transaction of their own. It writes to
 * the import and to nothing else.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RequestPreviewResult =
  | { status: "requested"; import: ImportState }
  | { status: "not_found" | "executing" }
  | VersionConflict;

/** Lets the worker make the preview, also again for one that got stuck. */
export async function requestPreview(
  actor: Actor,
  importId: string,
  version: number,
): Promise<RequestPreviewResult> {
  if (!UUID.test(importId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const refused = await lockImport(client, importId, version);
    if (refused) return refused;
    // An executed import has no time limit any more.
    const changed = await client.query(
      `UPDATE task_import
          SET status = 'previewing', summary = NULL, error_code = NULL,
              expires_at = COALESCE(expires_at, now() + interval '7 days')
        WHERE id = $1 AND status <> 'executing'`,
      [importId],
    );
    if (!changed.rowCount) return { status: "executing" as const };
    const state = await selectImportState(client, importId);
    const job: ImportJob = {
      actor: { accountId: actor.accountId, tokenId: actor.tokenId },
      importId: state.id,
      version: state.version,
    };
    await enqueue("imports.preview", job, { client, maxAttempts: 3 });
    return { status: "requested" as const, import: state };
  });
}

/** What the preview says about one task. */
type Result = {
  taskId: string | null;
  changes: Difference[];
  unmapped: UnmappedValue[];
  errors: LinkError[];
  comments: { id: string; outcome: "new" | "imported" }[];
};
export type PreviewItem = {
  /** From 1, in the order of the upload. */
  number: number;
  id: string;
  title: string;
  outcome: PreviewOutcome;
} & Result;
export type PreviewField = keyof PreviewItem;

const NOTHING: ImportSummary = {
  new: 0,
  same: 0,
  different: 0,
  trashed: 0,
  invalid: 0,
  newComments: 0,
  importedComments: 0,
  unmapped: 0,
  errors: 0,
};

function outcomeOf(item: ComparedItem): PreviewOutcome {
  if (item.taskId && !item.task) return "trashed";
  if (item.errors.length > 0) return "invalid";
  if (!item.task) return "new";
  return item.changes.length > 0 ? "different" : "same";
}

/**
 * What the execution goes by. The version leaves out what the task waits for, whose ids are in
 * blockedBy, and what others write in the description.
 */
const toStore = (item: ComparedItem) => {
  const isNew = new Set(item.newComments);
  const result: Result & {
    blockedBy: string[];
    descriptionRevision?: number;
  } = {
    taskId: item.taskId,
    changes: item.changes,
    unmapped: item.unmapped,
    errors: item.errors,
    comments: (item.data.comments ?? []).map(({ id }) => ({
      id,
      outcome: isNew.has(id) ? "new" : "imported",
    })),
    blockedBy: item.task?.blockedBy.map(({ id }) => id) ?? [],
    descriptionRevision: item.task?.descriptionRevision,
  };
  return {
    number: item.number,
    outcome: outcomeOf(item),
    version: item.task?.version ?? null,
    result,
  };
};

async function makePreview(job: ImportJob): Promise<void> {
  const compareNext = await startComparison(job, "previewing");
  if (!compareNext) return;
  const summary = { ...NOTHING };
  for (let done = 0; ;) {
    const items = await whileCurrent(
      job,
      "previewing",
      async (client, from) => {
        const items = (await compareNext(client, from, done)).map(toStore);
        await client.query(
          `UPDATE task_import_item i
              SET outcome = r.outcome, result = r.result, task_version = r.version,
                  step = 'task', executed = NULL, problems = '[]', comments_added = 0,
                  overwrite = false, depth = 0, comparison = NULL
             FROM jsonb_to_recordset($2::jsonb)
               AS r (number integer, outcome text, version integer, result jsonb)
            WHERE i.import_id = $1 AND i.number = r.number`,
          [job.importId, JSON.stringify(items)],
        );
        return items;
      },
    );
    if (!items) return;
    if (items.length === 0) break;
    done = items.at(-1)!.number;
    for (const { outcome, result } of items) {
      summary[outcome] += 1;
      summary.unmapped += result.unmapped.length;
      summary.errors += result.errors.length;
      for (const { outcome } of result.comments) {
        summary[outcome === "new" ? "newComments" : "importedComments"] += 1;
      }
    }
  }
  await finish(job, "previewed", { summary });
}

async function finish(
  job: ImportJob,
  status: "previewed" | "failed",
  more: { summary?: ImportSummary; errorCode?: string },
): Promise<void> {
  await whileCurrent(job, "previewing", (client) =>
    client.query(
      "UPDATE task_import SET status = $2, summary = $3, error_code = $4 WHERE id = $1",
      [
        job.importId,
        status,
        more.summary ? JSON.stringify(more.summary) : null,
        more.errorCode ?? null,
      ],
    ),
  );
}

/** The job of the worker. */
export async function runPreview(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as ImportJob;
  try {
    await makePreview(job);
  } catch (error) {
    if (lastAttempt) await finish(job, "failed", { errorCode: "internal" });
    throw error;
  }
}

const ITEM_SQL: Record<PreviewField, string> = {
  number: "t.number",
  id: "t.data->>'id'",
  title: "t.data->>'title'",
  outcome: "t.outcome",
  taskId: "t.result->'taskId'",
  changes: "t.result->'changes'",
  unmapped: "t.result->'unmapped'",
  errors: "t.result->'errors'",
  comments: "t.result->'comments'",
};

/** The tasks of a complete preview in the order of the upload. */
export const listPreview = (
  actor: Actor,
  importId: string,
  input: ItemQuery & {
    outcome?: PreviewOutcome;
    /** Only tasks with a value that cannot be mapped. */
    unmapped?: boolean;
    fields: readonly PreviewField[];
  },
): Promise<ItemPage<Partial<PreviewItem>>> =>
  listItems(actor, importId, input, {
    fields: Object.fromEntries(input.fields.map((f) => [f, ITEM_SQL[f]])),
    shown: "i.status = 'previewed'",
    filters: [
      input.unmapped
        ? {
            by: "(jsonb_array_length(t.result->'unmapped') > 0)::text",
            value: "true",
          }
        : { by: "t.outcome", value: input.outcome },
    ],
  });
