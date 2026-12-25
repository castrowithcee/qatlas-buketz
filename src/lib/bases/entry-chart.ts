import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { comparedAs, loadShape } from "./entry";
import {
  invalidQuery,
  type GroupedValue,
  type InvalidQuery,
  type TooSlowQuery,
} from "./entry-filter";
import {
  checkGroup,
  countPending,
  fieldsIn,
  inTime,
  loadFilter,
  pickFields,
  readSummary,
  type BaseFieldSummary,
  type Filter,
} from "./entry-query";
import { seesTable } from "./fields";
import {
  loadResultSets,
  startReading,
  type FormulaReading,
} from "./formula-live";
import type { chartQuery } from "./view-options";

/**
 * What a chart of the entries of a table draws. The function app.base_entry_chart calculates it, with the filter, the
 * rights and the values of formulas that summarizeBaseEntries has.
 */

type Amount = {
  /** How many entries. */
  count: number;
  /** What is drawn: the count, or the sum or average of the field, null without any value. */
  amount: number | null;
};
export type BaseChartPart = Amount & {
  /** As summarizeBaseEntries tells a group. Null for the entries without a value, and in the rest. */
  value: GroupedValue;
  /** Of a link alone: the name or title of what value is the id of. */
  name?: string | null;
  /** Of the rest alone: how many groups it has. An entry in several of them counts once. */
  combined?: number;
};
export type BaseChart = Amount & {
  /**
   * In the order of their values, behind them the entries without one and then the rest. Empty without a
   * group. split has one amount for each of secondGroups, in their order.
   */
  groups: (BaseChartPart & { split?: Amount[] })[];
  /** What the groups are divided by, each over all entries, in the same order. */
  secondGroups: BaseChartPart[];
  /**
   * What the actor does not see and the numbers lack, as the summaries tell it: of the value, of the groups and of
   * the second groups. Each only where it can lack something.
   */
  hidden: { value?: number; group?: number; secondGroup?: number };
};
export type ReadBaseChartResult =
  | (BaseChart & {
      status: "ok";
      /** As in summarizeBaseEntries. */
      pendingEntries?: number;
    })
  | { status: "not_found" }
  | InvalidQuery
  | TooSlowQuery;

type Drawn = {
  count: number;
  summary: Record<string, BaseFieldSummary>;
  hidden?: { group?: number; second?: number };
  cells?: [part: number, second: number, count: number, amount: number][];
} & Partial<
  Record<"group" | "second", (BaseChartPart & { part: number })[] | null>
>;

/** JSON.parse cannot hold every number of the database. */
const finite = (amount: number | null) =>
  amount !== null && Number.isFinite(amount) ? amount : null;

/**
 * The entries that match the filter as a chart, by up to two fields. Of the groups of each only so many stand on
 * their own as it asks for: the latest periods, else those with the largest amounts. All others are one rest,
 * calculated from its entries. An amount can be 0 or less, which a ring cannot draw.
 */
export function readBaseChart(
  actor: Actor,
  baseId: string,
  tableId: string,
  query: ReturnType<typeof chartQuery> & {
    filter?: Filter;
    reading?: FormulaReading;
  },
): Promise<ReadBaseChartResult> {
  const { value, groupBy } = query;
  const read = async (client: PoolClient): Promise<ReadBaseChartResult> => {
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const { fields } = await loadShape(client, tableId);
    if (fields.length === 0) return { status: "not_found" };
    const refused = ({ message }: InvalidQuery) =>
      invalidQuery("chart", message);
    const summed = pickFields(
      fields,
      value.summary === "count" ? [] : [value.fieldId],
      "summarize",
    );
    if ("status" in summed) return refused(summed);
    const as = summed[0] && comparedAs(summed[0]);
    if (as && (as.list || as.type !== "number")) {
      return invalidQuery("chart", "Only a number has a sum and an average.");
    }
    for (const group of groupBy) {
      const checked = checkGroup(fields, group);
      if ("status" in checked) return refused(checked);
    }
    const filter = await loadFilter(client, fields, query.filter);
    if (filter.status !== "ok") return filter;
    const [group, second] = groupBy.map(
      ({ fieldId, interval, descending, most }) => ({
        field: fieldId.toLowerCase(),
        interval,
        direction: descending ? "desc" : "asc",
        most,
      }),
    );
    const named = summed.map(({ id }) => id);
    const request = {
      filter: filter.filter,
      fields: named,
      measure: value.summary,
      group,
      second,
      results: await loadResultSets(
        client,
        tableId,
        fields,
        [
          ...fieldsIn(filter.filter),
          ...named,
          ...[group, second].flatMap((by) => by?.field ?? []),
        ],
        filter.filter,
        query.reading ?? startReading(),
      ),
    };
    const { rows } = await client.query<{ result: Drawn | null }>(
      "SELECT app.base_entry_chart($1, $2::jsonb) AS result",
      [tableId, JSON.stringify(request)],
    );
    const { result } = rows[0]!;
    // The table was deleted meanwhile.
    if (!result) return { status: "not_found" };
    const { count, hidden = {} } = result;
    const summary = readSummary(result.summary, summed)[named[0] ?? ""];
    const cells = new Map(
      result.cells?.map(([part, by, count, amount]) => [
        `${part} ${by}`,
        { count, amount: finite(amount) },
      ]),
    );
    const secondParts = result.second ?? [];
    const toPart = ({
      value = null,
      name,
      combined,
      count,
      amount,
    }: BaseChartPart): BaseChartPart => ({
      value,
      ...(name !== undefined && { name }),
      ...(combined && { combined }),
      count,
      amount: finite(amount),
    });
    return {
      status: "ok",
      count,
      amount:
        value.summary === "count" ? count : (summary?.[value.summary] ?? null),
      groups: (result.group ?? []).map((group) => ({
        ...toPart(group),
        ...(second && {
          split: secondParts.map(
            ({ part }) =>
              cells.get(`${group.part} ${part}`) ?? {
                count: 0,
                amount: value.summary === "count" ? 0 : null,
              },
          ),
        }),
      })),
      secondGroups: secondParts.map(toPart),
      hidden: {
        ...(summary?.hidden !== undefined && { value: summary.hidden }),
        ...(hidden.group !== undefined && { group: hidden.group }),
        ...(hidden.second !== undefined && { secondGroup: hidden.second }),
      },
      ...(await countPending(client, tableId, { fields })),
    };
  };
  return inTime(() => withActingAccount(actor, read));
}
