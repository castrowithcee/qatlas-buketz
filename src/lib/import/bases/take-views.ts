import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  changeBaseView,
  createBaseView,
  resolveAllBaseOptions,
} from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { VIEW_NAME_MAX_LENGTH } from "@/lib/views/rules";
import type { ImportJob } from "../job";
import type { BaseComparison } from "./comparison";
import { keyOf, type SourceView } from "./format";
import { throwWhenClosed, whileCurrent, type ImportBase } from "./job";
import type { TablePlan } from "./mapping";
import { recordOrigins, whileExecuting } from "./structure";
import { entriesInViews, translateView } from "./views";

/**
 * The step of the execution that adds the saved views of the source, for whoever imports. It comes last, because
 * a view can name anything else. One that an earlier import has added stays as it is, also when somebody deleted it.
 */

/** Per transaction. */
const PART = 20;

export type ViewCounts = {
  source: number;
  base: number;
  /** Those of the source of which something has no counterpart in the base. */
  incomplete: number;
};

type OneView = { table: TablePlan; view: SourceView };
/** Those of all tables that come. */
const viewsOf = ({
  plan,
  structure,
}: Pick<BaseComparison, "plan" | "structure">): OneView[] =>
  structure.tables.flatMap(({ id, views = [] }) => {
    const table = plan.tables.get(id)!;
    return table.entry.action === "skip"
      ? []
      : views.map((view) => ({ table, view }));
  });
const keyOfView = ({ table, view }: OneView) => keyOf(table.source.id, view.id);

/** Those that an import has added, by keyOfView, and whether they are still there for the account. */
async function selectKnownViews(
  client: PoolClient,
  { baseId, source }: ImportBase,
): Promise<Map<string, boolean>> {
  // Those of a table that is gone for good went with it, and it may have come again.
  const { rows } = await client.query<{
    table: string;
    id: string;
    isThere: boolean;
  }>(
    `SELECT o.origin_table AS "table", o.origin_id AS id,
            EXISTS (SELECT 1 FROM base_view v WHERE v.id = o.view_id) AS "isThere"
       FROM base_import_origin o
       JOIN base_import_origin t ON t.base_id = o.base_id AND t.source = o.source AND t.kind = 'table'
                                AND t.origin_table = '' AND t.origin_field = '' AND t.origin_id = o.origin_table
      WHERE o.base_id = $1 AND o.source = $2 AND o.kind = 'view'
        AND (o.view_id IS NOT NULL OR o.imported_at >= t.imported_at)`,
    [baseId, source],
  );
  return new Map(
    rows.map(({ table, id, isThere }) => [keyOf(table, id), isThere]),
  );
}

type PlannedView = OneView & {
  presentation: SourceView["presentation"];
  options: BaseViewOptions | null;
  isWhole: boolean;
};
/** The views with what the base has of all that they name. */
async function planViews(
  client: PoolClient,
  actor: Actor,
  base: ImportBase,
  views: OneView[],
  { plan }: Pick<BaseComparison, "plan">,
): Promise<PlannedView[]> {
  const entries = new Map<string, string>();
  for (const [table, ids] of entriesInViews(views, plan)) {
    const { rows } = await client.query<{ originId: string; id: string }>(
      `SELECT origin_id AS "originId", entry_id AS id FROM base_import_origin
        WHERE base_id = $1 AND source = $2 AND kind = 'entry' AND origin_table = $3 AND origin_field = ''
          AND origin_id = ANY ($4::text[])`,
      [base.baseId, base.source, table, [...ids]],
    );
    for (const { originId, id } of rows)
      entries.set(keyOf(table, originId), id);
  }
  const planned: PlannedView[] = [];
  for (const table of new Set(views.map((one) => one.table))) {
    const own = views
      .filter((one) => one.table === table)
      .map(({ view }) => ({
        ...{ table, view, presentation: view.presentation },
        ...translateView(view, table, {
          plan,
          entry: (of, id) => entries.get(keyOf(of, id)),
        }),
      }));
    const readable = own.flatMap((one) =>
      one.options ? { ...one, options: one.options } : [],
    );
    const resolved =
      table.target && readable.length > 0
        ? await resolveAllBaseOptions(
            actor,
            base.baseId,
            table.target.id,
            readable,
          )
        : null;
    const results = new Map(
      readable.map(({ view }, i) => [view, resolved?.[i] ?? null]),
    );
    for (const one of own) {
      const found = results.get(one.view);
      const options = found?.options ?? null;
      // A board without its groups cannot be one.
      const isBare = one.presentation === "board" && !options?.group;
      planned.push({
        ...one,
        options,
        presentation: isBare ? "table" : one.presentation,
        isWhole: one.isWhole && found?.ignored.length === 0,
      });
    }
  }
  return planned;
}

export const nameOf = ({ name }: Pick<SourceView, "name">) =>
  name
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, VIEW_NAME_MAX_LENGTH)
    .trim()
    .toWellFormed();

/** The id of the new view, null when the table does not take it. */
async function addView(
  actor: Actor,
  { baseId }: ImportBase,
  { table, view, presentation, options }: PlannedView,
): Promise<string | null> {
  if (!table.target || !options) return null;
  const tableId = table.target.id;
  const input = { name: nameOf(view), presentation, options };
  const made = await createBaseView(actor, baseId, tableId, input);
  if (made.status !== "created") return null;
  const { id, version } = made.view;
  // Whoever may not share keeps it for itself.
  if (view.shared) {
    throwWhenClosed(
      await changeBaseView(actor, baseId, tableId, id, {
        version,
        shared: true,
      }),
    );
  }
  return id;
}

/** Adds the views that no import has added yet. False when the import no longer waits for this job. */
export async function takeViews(
  job: ImportJob,
  comparison: BaseComparison,
): Promise<boolean> {
  const all = viewsOf(comparison);
  if (all.length === 0) return true;
  const planned = await whileCurrent(job, async (client, base) => {
    const known = await selectKnownViews(client, base);
    const open = all.filter((one) => !known.has(keyOfView(one)));
    return planViews(client, job.actor, base, open, comparison);
  });
  if (!planned) return false;
  for (let at = 0; at < planned.length; at += PART) {
    const isCurrent = await whileExecuting(job, async (client, base) => {
      const made: Parameters<typeof recordOrigins>[2][number][] = [];
      // Another import from this source may have been faster.
      const known = await selectKnownViews(client, base);
      for (const one of planned.slice(at, at + PART)) {
        if (known.has(keyOfView(one))) continue;
        const target = await addView(job.actor, base, one);
        if (!target) continue;
        const { table, view } = one;
        made.push({
          ...{ kind: "view", table: table.source.id, field: null },
          ...{ source: view.id, target },
        });
      }
      await recordOrigins(client, base, made);
      return true;
    });
    if (!isCurrent) return false;
  }
  return true;
}

/** How many the import would add. */
export async function countNewViews(
  client: PoolClient,
  base: ImportBase,
  comparison: BaseComparison,
): Promise<number> {
  const all = viewsOf(comparison);
  if (all.length === 0) return 0;
  const known = await selectKnownViews(client, base);
  return all.filter((one) => !known.has(keyOfView(one))).length;
}

export async function countViews(
  client: PoolClient,
  actor: Actor,
  base: ImportBase,
  comparison: BaseComparison,
): Promise<ViewCounts> {
  const all = viewsOf(comparison);
  if (all.length === 0) return { source: 0, base: 0, incomplete: 0 };
  const known = await selectKnownViews(client, base);
  const planned = await planViews(client, actor, base, all, comparison);
  return {
    source: all.length,
    base: all.filter((one) => known.get(keyOfView(one))).length,
    incomplete: planned.filter(({ isWhole }) => !isWhole).length,
  };
}
