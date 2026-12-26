import {
  CHART_COLORS,
  type ChartAmount,
  type ChartColor,
  type ChartDrawing,
  type ChartPart,
} from "@/app/_ui/chart/drawing";
import { INTERVALS } from "@/app/_ui/view-levels";
import type { BaseChart, BaseChartPart, BasePerson } from "@/lib/bases";
import { periodsBetween } from "@/lib/bases/periods";
import type { BaseInterval } from "@/lib/bases/rules";
import { hasPeriods, type BaseViewOptions } from "@/lib/bases/view-options";
import { amountText, countText, groupText } from "./entry-text";
import { groupKey } from "./request";
import { shownAs, type EntryField } from "./types";

/** With more parts than this no empty periods are shown between them. */
const MOST_PERIODS = 60;
/** The rest is drawn up to so many times the largest other part. */
const MOST_OVER = 2;

const shortMonth = new Intl.DateTimeFormat("de-DE", {
  month: "short",
  year: "2-digit",
  timeZone: "UTC",
});

function shortPeriod(value: string, interval: BaseInterval): string {
  if (interval === "month") return shortMonth.format(new Date(`${value}-01`));
  if (interval === "week") {
    const [year = "", week] = value.split("-W");
    return `KW ${Number(week)}/${year.slice(2)}`;
  }
  if (interval === "year") return value;
  const [year = "", month, day] = value.split("-");
  return `${day}.${month}.${year.slice(2)}`;
}

/**
 * Each value has the color that it has in every chart, unless another one shown beside it was given it first. Of
 * options it goes by their order, so that the first ones differ in any case.
 */
function colorsOf(
  parts: BaseChartPart[],
  field: EntryField | undefined,
): ChartColor[] {
  const options = (field && shownAs(field)?.options) ?? [];
  const taken = new Set<ChartColor>();
  return parts.map(({ value }) => {
    if (value === null) return "neutral";
    const known = options.findIndex(({ id }) => id === value);
    const wanted =
      known >= 0
        ? known
        : [...String(value)].reduce(
            (all, one) => (all * 31 + one.codePointAt(0)!) >>> 0,
            0,
          );
    const color =
      CHART_COLORS.map(
        (_, at) => CHART_COLORS[(wanted + at) % CHART_COLORS.length]!,
      ).find((one) => !taken.has(one)) ?? "neutral";
    taken.add(color);
    return color;
  });
}

/** Periods in their order, behind what is earlier than all of them, everything else by its amount. */
function inOrder(parts: BaseChartPart[], isPeriod: boolean): number[] {
  const rank = ({ value, combined }: BaseChartPart) =>
    combined ? (isPeriod ? 0 : 3) : value === null ? 2 : 1;
  return parts
    .map((_, at) => at)
    .sort((a, b) => {
      const [one, other] = [parts[a]!, parts[b]!];
      if (rank(one) !== rank(other)) return rank(one) - rank(other);
      if (isPeriod) return String(one.value) < String(other.value) ? -1 : 1;
      return (other.amount ?? -Infinity) > (one.amount ?? -Infinity)
        ? 1
        : other.amount === one.amount
          ? 0
          : -1;
    });
}

/** The chart of a table as Chart draws it. The options are those that it was read with. */
export function chartDrawing(
  chart: BaseChart,
  options: BaseViewOptions,
  fields: EntryField[],
  people: BasePerson[],
  tableName: string,
): ChartDrawing {
  // Fitted to a chart they have one.
  const { kind, value, secondGroup } = options.chart!;
  const { summary } = value;
  const fieldOf = (id?: string) => fields.find((field) => field.id === id);
  const summed = summary === "count" ? null : (fieldOf(value.fieldId) ?? null);
  const by = (group: BaseViewOptions["group"] | undefined) => {
    const field = fieldOf(group?.fieldId);
    const interval = group?.interval ?? "day";
    const isPeriod = field !== undefined && hasPeriods(field);
    return {
      field,
      isPeriod,
      interval,
      name: isPeriod
        ? INTERVALS.find(({ id }) => id === interval)!.name
        : (field?.name ?? ""),
      label({ value, name, combined }: BaseChartPart) {
        if (combined) return `${isPeriod ? "Früher" : "Weitere"} (${combined})`;
        if (value === null) return "Ohne Angabe";
        return field
          ? groupText(field, { value, name }, interval, people)
          : String(value);
      },
    };
  };
  const first = by(options.group);
  const second = by(secondGroup);

  /** The sum of no entries is 0, that of entries without a value is none. */
  const toAmount = ({ count, amount }: ChartAmount): ChartAmount => ({
    count,
    amount: count === 0 && summary === "sum" ? 0 : amount,
  });
  const seriesOrder = inOrder(chart.secondGroups, second.isPeriod);
  const seriesColors = colorsOf(chart.secondGroups, second.field);
  const isSplit =
    secondGroup !== undefined && kind !== "ring" && kind !== "number";
  const series = seriesOrder.map((at) => {
    const part = chart.secondGroups[at]!;
    return {
      ...toAmount(part),
      key: groupKey(part),
      label: second.label(part),
      color: seriesColors[at]!,
    };
  });

  const nothing: ChartAmount = {
    count: 0,
    amount: summary === "average" ? null : 0,
  };
  const partColors = colorsOf(chart.groups, first.field);
  const hasAxis = kind === "column" || kind === "bar";
  const largest = Math.max(
    0,
    ...chart.groups.map(({ amount, combined }) =>
      combined ? 0 : Math.abs(amount ?? 0),
    ),
  );
  const read = inOrder(chart.groups, first.isPeriod).map((at): ChartPart => {
    const part = chart.groups[at]!;
    const isRest = part.combined !== undefined;
    return {
      ...toAmount(part),
      key: groupKey(part),
      label: first.label(part),
      ...(first.isPeriod &&
        part.value !== null && {
          short: shortPeriod(String(part.value), first.interval),
        }),
      color:
        kind === "ring"
          ? partColors[at]!
          : part.value === null
            ? "neutral"
            : CHART_COLORS[0],
      // A line goes from value to value, and in time from period to period. Beside a far larger rest nothing else
      // could be told apart.
      ...(((kind === "line" &&
        (isRest || (first.isPeriod && part.value === null))) ||
        (hasAxis &&
          isRest &&
          largest > 0 &&
          Math.abs(part.amount ?? 0) > MOST_OVER * largest)) && {
        isAside: true,
      }),
      ...(isSplit && {
        split: seriesOrder.map((at) => toAmount(part.split![at]!)),
      }),
    };
  });

  /** With those between them that have no entries. */
  function withEmpty(parts: ChartPart[]): ChartPart[] {
    const values = chart.groups.flatMap(({ value }) =>
      value === null ? [] : [String(value)],
    );
    values.sort();
    const { isPeriod, interval } = first;
    if (!isPeriod || kind === "ring" || values.length === 0) return parts;
    const others = parts.length - values.length;
    const all = periodsBetween(
      values[0]!,
      values.at(-1)!,
      interval,
      MOST_PERIODS - others,
    );
    if (!all) return parts;
    const known = new Map(parts.map((part) => [part.key, part]));
    const between = all.map((value): ChartPart => {
      const key = groupKey({ value });
      return (
        known.get(key) ?? {
          ...nothing,
          key,
          label: first.label({ value, ...nothing }),
          short: shortPeriod(value, interval),
          color: CHART_COLORS[0],
          ...(isSplit && { split: series.map(() => nothing) }),
        }
      );
    });
    const from = parts.findIndex(({ key }) => key === between[0]!.key);
    return [
      ...parts.slice(0, from),
      ...between,
      ...parts.slice(from + values.length),
    ];
  }

  const amountLabel = !summed
    ? "Anzahl"
    : summary === "sum"
      ? summed.name
      : `${summed.name} im Durchschnitt`;
  const isGrouped = kind !== "number" && first.field !== undefined;
  const isFiltered = options.filter.conditions.length > 0;
  return {
    kind,
    title: [
      amountLabel,
      ...(isGrouped ? [` je ${first.name}`] : []),
      ...(isGrouped && isSplit ? [` und ${second.name}`] : []),
    ].join(""),
    groupLabel: first.field?.name ?? "",
    amountLabel,
    ...(kind === "number" && {
      caption: summed
        ? `${amountLabel} aus ${chart.count === 1 ? "1 Eintrag" : `${chart.count.toLocaleString("de-DE")} Einträgen`}`
        : `${chart.count === 1 ? "Eintrag" : "Einträge"} in „${tableName}“${isFiltered ? ", gefiltert" : ""}`,
    }),
    summary,
    parts: withEmpty(read),
    ...(isSplit && { series }),
    total: { count: chart.count, amount: chart.amount },
    format: (amount, isShort) =>
      amountText(
        // An average seldom ends by itself.
        summary === "average" ? Number(amount.toFixed(2)) : amount,
        summed,
        isShort,
      ),
    countText,
  };
}
