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
export type ChartPart<Value> = Amount & {
  /** Null for the entries without a value, and in the rest. */
  value: Value | null;
  /** Of a link alone: the name or title of what value is the id of. */
  name?: string | null;
  /** Of the rest alone: how many groups it has. An entry in several of them counts once. */
  combined?: number;
};
export type ChartParts<Value> = {
  /**
   * In the order of their values, behind them the entries without one and then the rest. Empty without a
   * group. split has one amount for each of secondGroups, in their order.
   */
  groups: (ChartPart<Value> & { split?: Amount[] })[];
  /** What the groups are divided by, each over all entries, in the same order. */
  secondGroups: ChartPart<Value>[];
};
/** A value as summarizeBaseEntries tells that of a group. */
export type BaseChartPart = ChartPart<NonNullable<GroupedValue>>;
export type BaseChart = Amount &
  ChartParts<NonNullable<GroupedValue>> & {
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

/** As the database tells the parts, null for what the chart is not divided by and without any entries. */
export type DrawnParts<Value> = {
  cells?:
    [part: number, second: number, count: number, amount: number][] | null;
} & Partial<
  Record<
    "group" | "second",
    (Partial<ChartPart<Value>> & Amount & { part: number })[] | null
  >
>;
type Drawn = DrawnParts<NonNullable<GroupedValue>> & {
  count: number;
  summary: Record<string, BaseFieldSummary>;
  hidden?: { group?: number; second?: number };
};

/** JSON.parse cannot hold every number of the database. */
export const finite = (amount: number | null) =>
  amount !== null && Number.isFinite(amount) ? amount : null;

export function toChartParts<Value>(
  { cells, group, second }: DrawnParts<Value>,
  isCount: boolean,
): ChartParts<Value> {
  const byPart = new Map(
    cells?.map(([part, by, count, amount]) => [
      `${part} ${by}`,
      { count, amount: finite(amount) },
    ]),
  );
  const toPart = ({
    value = null,
    name,
    combined,
    count,
    amount,
  }: Partial<ChartPart<Value>> & Amount): ChartPart<Value> => ({
    value,
    ...(name !== undefined && { name }),
    ...(combined && { combined }),
    count,
    amount: finite(amount),
  });
  return {
    groups: (group ?? []).map((one) => ({
      ...toPart(one),
      ...(second && {
        split: second.map(
          ({ part }) =>
            byPart.get(`${one.part} ${part}`) ?? {
              count: 0,
              amount: isCount ? 0 : null,
            },
        ),
      }),
    })),
    secondGroups: (second ?? []).map(toPart),
  };
}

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
    /** As in listBaseEntries. */
    withoutAccount?: boolean;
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
      ...(query.withoutAccount && { withoutAccount: true }),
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
    return {
      status: "ok",
      count,
      amount:
        value.summary === "count" ? count : (summary?.[value.summary] ?? null),
      ...toChartParts(result, value.summary === "count"),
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
