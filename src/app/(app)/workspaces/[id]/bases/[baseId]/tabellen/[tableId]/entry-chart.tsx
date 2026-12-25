"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Chart } from "@/app/_ui/chart/chart";
import { markOf, type ChartDrawing } from "@/app/_ui/chart/drawing";
import { Select } from "@/app/_ui/choice";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import type { BaseChart, BaseEntry } from "@/lib/bases";
import type { BaseViewOptions } from "@/lib/bases/view-options";
import { chartDrawing } from "./chart-drawing";
import { countText, entryName, entryPreview, fieldText } from "./entry-text";
import type { EntryWindows, Snapshot } from "./entry-windows";
import { PAGE, pageOf } from "./lines";
import type { AskedPart } from "./request";
import { useSource } from "./source";
import { WithoutAccountSign } from "./without-account-sign";
import type { EntryField } from "./types";

/** What the numbers lack, because the account may not see it. */
function hiddenNotes(
  { hidden }: BaseChart,
  { chart, group }: BaseViewOptions,
  fields: EntryField[],
): string[] {
  const isFormula = (id?: string) =>
    fields.find((field) => field.id === id)?.type === "formula";
  const summed = chart?.value.summary === "count" ? undefined : chart?.value;
  const groups = [
    ...(hidden.group ? [group?.fieldId] : []),
    ...(hidden.secondGroup ? [chart?.secondGroup?.fieldId] : []),
  ];
  return [
    ...new Set([
      ...(hidden.value
        ? [
            isFormula(summed?.fieldId)
              ? "Einträge, deren Ergebnis für dich nicht verfügbar ist, fehlen in diesen Werten."
              : "Verknüpfungen, die du nicht sehen darfst, fehlen in diesen Werten.",
          ]
        : []),
      ...groups.map((id) =>
        isFormula(id)
          ? "Einträge, deren Ergebnis für dich nicht verfügbar ist, stehen unter „Ohne Angabe“."
          : "Verknüpfungen, die du nicht sehen darfst, haben hier keine Gruppe.",
      ),
    ]),
  ];
}

type Shared = {
  windows: EntryWindows;
  shown: Snapshot;
  onOpen: (entry: BaseEntry) => void;
  /** Null closes it. `count`: how many entries stand behind it. */
  onPart: (part: AskedPart | null, count: number) => void;
};

/** The entries of a table as numbers, and in a window those behind the part that was pressed. */
export function EntryChart({
  chart,
  options,
  part,
  isCovered,
  tableName,
  ...shared
}: Shared & {
  chart: BaseChart;
  options: BaseViewOptions;
  part: AskedPart | null;
  /** An open entry lies over the window, which is there again once that is closed. */
  isCovered: boolean;
  tableName: string;
}) {
  const { fields, people } = useSource();
  const drawing = useMemo(
    () => chartDrawing(chart, options, fields, people, tableName),
    [chart, options, fields, people, tableName],
  );
  const { shown, windows, onPart } = shared;
  const pick = (next: AskedPart) =>
    onPart(next, markOf(drawing, next)?.count ?? 0);
  const { kind } = drawing;
  return (
    <div className="flex max-w-4xl min-w-0 flex-col gap-3.5">
      <h3 className="mt-1 text-[0.9375rem] font-semibold wrap-anywhere">
        {drawing.title}
      </h3>
      {kind !== "number" && !options.group ? (
        <p className="text-muted text-sm">
          Wähle ein Feld, nach dem das Diagramm die Einträge gruppiert.
        </p>
      ) : (
        <Chart drawing={drawing} onPick={pick} />
      )}
      {hiddenNotes(chart, options, fields).map((note) => (
        <p key={note} className="text-muted text-sm">
          {note}
        </p>
      ))}
      {part && (
        <PartEntries
          {...{ shown, windows, drawing, part, isCovered }}
          onOpen={shared.onOpen}
          onPick={pick}
          onClose={() => onPart(null, chart.count)}
          summed={
            options.chart!.value.summary === "count"
              ? undefined
              : options.chart!.value.fieldId
          }
          second={options.chart!.secondGroup?.fieldId}
        />
      )}
    </div>
  );
}

const ALL = "all";

/** The entries behind a part. It stays while one of them is open, and then has its place again. */
function PartEntries({
  windows,
  shown,
  drawing,
  part,
  isCovered,
  summed,
  second,
  onOpen,
  onPick,
  onClose,
}: Pick<Shared, "windows" | "shown" | "onOpen"> & {
  drawing: ChartDrawing;
  part: AskedPart;
  isCovered: boolean;
  /** The ids of the fields. */
  summed?: string;
  second?: string;
  onPick: (part: AskedPart) => void;
  onClose: () => void;
}) {
  const { fields, people } = useSource();
  const [limit, setLimit] = useState({ of: windows, count: PAGE });
  const [last, setLast] = useState<string | null>(null);
  const most = limit.of === windows ? limit.count : PAGE;
  // The view has no groups, so all of them stand in one section.
  const section = shown.sections[0]!;
  const { count } = section;
  const pages = Array.from(
    { length: Math.ceil(Math.min(most, count) / PAGE) },
    (_, n) => pageOf(section, n * PAGE),
  );
  useEffect(() => windows.show(pages));
  const loaded = pages.flatMap(
    ({ key }) => shown.pages.get(key)?.entries ?? [],
  );
  const isLoading = pages.some(({ key }) => !shown.pages.has(key));
  // Below what was opened, so that its own state outlives that.
  if (isCovered) return null;

  const mark = markOf(drawing, part);
  const names = [mark?.part?.label, mark?.series?.label].filter(Boolean);
  const field = fields.find(({ id }) => id === summed);
  const { split } = mark?.part ?? {};
  const { series = [] } = drawing;
  return (
    <Sheet
      title={names.join(", ") || drawing.title}
      onClose={onClose}
      footer={null}
      full
    >
      <p className="text-muted text-sm">
        {field &&
          mark &&
          `${drawing.amountLabel}: ${mark.amount === null ? "kein Wert" : drawing.format(mark.amount)}, `}
        {countText(count)}
      </p>
      {split && part.group !== undefined && (
        // Some colors of a part are too narrow for a finger.
        <Select
          label={fields.find(({ id }) => id === second)?.name ?? ""}
          options={[
            { id: ALL, name: "Alle" },
            ...series
              .map(({ key, label }, at) => ({
                id: `=${key}`,
                name: `${label} (${split[at]!.count.toLocaleString("de-DE")})`,
                count: split[at]!.count,
              }))
              .filter(({ id, count }) => count > 0 || id === `=${part.second}`),
          ]}
          value={part.second === undefined ? ALL : `=${part.second}`}
          onChange={({ target: { value } }) =>
            onPick({
              group: part.group,
              ...(value !== ALL && { second: value.slice(1) }),
            })
          }
        />
      )}
      {shown.failed && (
        <div className="flex flex-col items-start gap-2">
          <Notice tone="error">
            {shown.isTooSlow
              ? "Die Berechnung der Formeln dauert zu lange. Verkleinere den Filter oder vereinfache die Formel."
              : "Nicht alle Einträge wurden geladen. Prüfe die Verbindung und versuche es erneut."}
          </Notice>
          <Button onClick={() => void windows.refresh()}>
            Erneut versuchen
          </Button>
        </div>
      )}
      {count === 0 && <p className="text-sm">Dahinter steht kein Eintrag.</p>}
      {loaded.length > 0 && (
        <ul aria-label="Einträge" className="-mx-2 flex flex-col">
          {loaded.map((entry) => {
            const preview = entryPreview(entry, fields, people);
            return (
              <li key={entry.id} className="border-rule not-first:border-t">
                <button
                  type="button"
                  data-autofocus={entry.id === last || undefined}
                  onClick={() => {
                    setLast(entry.id);
                    onOpen(entry);
                  }}
                  className="hover:bg-hover rounded-control flex min-h-11 w-full items-center gap-3 px-2 py-1.5 text-left focus-visible:-outline-offset-2"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 font-[550]">
                      <span className="min-w-0 wrap-anywhere">
                        {entryName(entry, fields, people)}
                      </span>
                      <WithoutAccountSign entry={entry} />
                    </span>
                    {preview && (
                      <span className="text-muted block truncate text-[0.8125rem]">
                        {preview}
                      </span>
                    )}
                  </span>
                  {field && (
                    <span className="shrink-0 tabular-nums">
                      {fieldText(entry, field, people) || "–"}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {isLoading && !shown.failed && (
        <p role="status" className="text-muted text-sm">
          Einträge werden geladen …
        </p>
      )}
      {most < count && !isLoading && (
        <Button
          className="self-start"
          onClick={() => setLimit({ of: windows, count: most + PAGE })}
        >
          Weitere Einträge zeigen
        </Button>
      )}
    </Sheet>
  );
}
