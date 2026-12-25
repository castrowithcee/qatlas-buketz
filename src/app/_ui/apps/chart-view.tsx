import { useCallback, useMemo, useRef } from "react";
import { chartDrawing } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/chart-drawing";
import type { AppChart } from "@/lib/apps";
import type { BaseChart, BaseChartPart } from "@/lib/bases";
import type { ChartOptions } from "@/lib/bases/view-options";
import { Chart } from "../chart/chart";
import type { ChartDrawing } from "../chart/drawing";
import { useNear } from "../use-near";
import { useAppScene, type AppFields } from "./data";
import { ViewFrame } from "./frame";
import type { BlockOf } from "./types";
import { useRemote } from "./use-remote";
import { peopleIn, shownField } from "./values";

type View = BlockOf<"view">;
type Parts = AppChart["groups"] | AppChart["secondGroups"];

/** Of a link only the name is told, so that stands for the id as well, the second time with its number. */
function toParts<T extends Parts[number]>(parts: T[]) {
  const seen = new Map<string, number>();
  return parts.map((part): T & BaseChartPart => {
    const { value } = part;
    if (value === null || typeof value !== "object") {
      return part as T & BaseChartPart;
    }
    if ("id" in value) return { ...part, value: value.id };
    const name = value.name ?? "";
    const times = (seen.get(name) ?? 0) + 1;
    seen.set(name, times);
    return {
      ...part,
      value: times > 1 ? `${name} ${times}` : name,
      name: value.name,
    };
  });
}

/** The numbers of a chart as Chart draws them. */
export function appChartDrawing(
  chart: AppChart,
  options: View["options"] & { chart: ChartOptions },
  fields: AppFields,
): ChartDrawing {
  const { group = null, chart: drawn } = options;
  const first = chart.groups.flatMap(({ value }) => value ?? []);
  const second = chart.secondGroups.flatMap(({ value }) => value ?? []);
  const named = [
    ...(group ? [shownField(group.fieldId, fields, first)] : []),
    ...(drawn.secondGroup
      ? [shownField(drawn.secondGroup.fieldId, fields, second)]
      : []),
    ...(drawn.value.summary !== "count"
      ? [shownField(drawn.value.fieldId, fields)]
      : []),
  ].flatMap((field) => field ?? []);
  const { count, amount } = chart;
  const numbers: BaseChart = {
    count,
    amount,
    groups: toParts(chart.groups),
    secondGroups: toParts(chart.secondGroups),
    hidden: {},
  };
  const drawing = chartDrawing(
    numbers,
    { ...options, group, filter: { match: "all", conditions: [] } },
    named,
    peopleIn([...first, ...second]),
    "",
  );
  // What else it says there is the name of the table.
  return drawn.kind === "number" && drawn.value.summary === "count"
    ? { ...drawing, caption: count === 1 ? "Eintrag" : "Einträge" }
    : drawing;
}

/** A chart or a single number of the entries of a view. */
export function ChartView({ block }: { block: View }) {
  const { data, fields } = useAppScene();
  const frame = useRef<HTMLElement>(null);
  const isNear = useNear(frame);
  const { id, options } = block;
  const load = useCallback(
    (signal: AbortSignal) => data.chart(id, signal),
    [data, id],
  );
  const remote = useRemote<AppChart>(load, isNear);
  const { value } = remote;
  const drawing = useMemo(() => {
    const { chart } = options;
    return value && chart
      ? appChartDrawing(value, { ...options, chart }, fields)
      : null;
  }, [value, options, fields]);
  return (
    <ViewFrame block={block} ref={frame} remote={remote}>
      {drawing && <Chart drawing={drawing} />}
    </ViewFrame>
  );
}
