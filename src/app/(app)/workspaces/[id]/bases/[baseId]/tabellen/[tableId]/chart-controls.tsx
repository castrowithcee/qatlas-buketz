"use client";

import { useId } from "react";
import { Segmented, Select } from "@/app/_ui/choice";
import { useDisplay } from "@/app/_ui/display-context";
import { NO_GROUP } from "@/app/_ui/display-options";
import { Icon, type IconName } from "@/app/_ui/icons";
import { INTERVALS } from "@/app/_ui/view-levels";
import type { BaseInterval, ChartKind } from "@/lib/bases/rules";
import type { ChartOptions } from "@/lib/bases/view-options";

const KINDS: { id: ChartKind; name: string; icon: IconName }[] = [
  { id: "column", name: "Säulen", icon: "chartColumn" },
  { id: "bar", name: "Balken", icon: "chartBar" },
  { id: "line", name: "Linie", icon: "chartLine" },
  { id: "ring", name: "Ring", icon: "chartPie" },
  { id: "number", name: "Kennzahl", icon: "hash" },
];

const COUNT = { id: "count", name: "Anzahl" };
const SUMMARIES = [
  COUNT,
  { id: "sum", name: "Summe" },
  { id: "average", name: "Durchschnitt" },
];
/** A chart of days seldom tells anything. */
const USUAL_INTERVAL: BaseInterval = "month";

function IntervalSelect({
  label,
  value = "day",
  onChange,
}: {
  label: string;
  value?: BaseInterval;
  onChange: (next: BaseInterval) => void;
}) {
  return (
    <Select
      label={label}
      options={INTERVALS}
      value={value}
      onChange={({ target }) => onChange(target.value as BaseInterval)}
    />
  );
}

/** What the chart of the open view draws, above it. The groups are those of the view. */
export function ChartControls() {
  const name = useId();
  const { choices, options, onChange } = useDisplay()!;
  if (options.presentation !== "chart") return null;
  const { chart = { kind: "column", value: { summary: "count" } } } = options;
  const { kind, value, secondGroup: second } = chart;
  const groups = choices.groups.filter(({ id }) => id !== NO_GROUP);
  const amounts = [choices.nameColumn, ...choices.columns].filter(({ id }) =>
    choices.summaries?.[id]?.includes("sum"),
  );
  const hasPeriods = (id: string) => choices.periods?.includes(id) ?? false;
  const change = (next: Partial<ChartOptions>) =>
    onChange({ ...options, chart: { ...chart, ...next } });

  function summarize(summary: string, fieldId?: string) {
    const id = fieldId ?? amounts[0]?.id;
    change({
      value:
        (summary === "sum" || summary === "average") && id
          ? { summary, fieldId: id }
          : { summary: "count" },
    });
  }
  return (
    <div className="flex max-w-4xl flex-col gap-3 noscript:hidden">
      <div className="md:self-start">
        <Segmented
          label="Art des Diagramms"
          name={name}
          compact
          options={KINDS.map(({ id, name, icon }) => ({
            id,
            label: (
              <span data-tip={name} className="flex items-center gap-1.5">
                <Icon name={icon} />
                <span className="max-md:sr-only">{name}</span>
              </span>
            ),
          }))}
          value={kind}
          onChange={(kind) => change({ kind })}
        />
      </div>
      <div className="flex flex-wrap gap-2.5 *:min-w-0 *:flex-[1_1_8rem] md:*:flex-[0_1_12rem]">
        {kind !== "number" && (
          <Select
            label="Gruppe"
            options={groups}
            empty={options.group === NO_GROUP ? "Feld wählen" : undefined}
            value={options.group === NO_GROUP ? "" : options.group}
            onChange={({ target: { value: id } }) =>
              onChange({
                ...options,
                group: id || NO_GROUP,
                interval: hasPeriods(id)
                  ? (options.interval ?? USUAL_INTERVAL)
                  : undefined,
              })
            }
          />
        )}
        {kind !== "number" && hasPeriods(options.group) && (
          <IntervalSelect
            label="Zeitraum"
            value={options.interval}
            onChange={(interval) => onChange({ ...options, interval })}
          />
        )}
        <Select
          label="Zusammenfassung"
          options={amounts.length > 0 ? SUMMARIES : [COUNT]}
          value={value.summary}
          onChange={({ target }) =>
            summarize(
              target.value,
              value.summary === "count" ? undefined : value.fieldId,
            )
          }
        />
        {value.summary !== "count" && (
          <Select
            label="Wert"
            options={amounts}
            value={value.fieldId}
            onChange={({ target }) => summarize(value.summary, target.value)}
          />
        )}
        {kind !== "number" && kind !== "ring" && (
          <Select
            label="Zweite Gruppe"
            options={groups}
            empty="Keine"
            value={second?.fieldId ?? ""}
            onChange={({ target: { value: id } }) =>
              change({
                secondGroup: id
                  ? {
                      fieldId: id,
                      ...(hasPeriods(id) && {
                        interval: second?.interval ?? USUAL_INTERVAL,
                      }),
                    }
                  : undefined,
              })
            }
          />
        )}
        {kind !== "number" &&
          kind !== "ring" &&
          second &&
          hasPeriods(second.fieldId) && (
            <IntervalSelect
              label="Zeitraum der zweiten Gruppe"
              value={second.interval}
              onChange={(interval) =>
                change({ secondGroup: { ...second, interval } })
              }
            />
          )}
      </div>
    </div>
  );
}
