"use client";

import { useRef } from "react";
import { useDisplay } from "@/app/_ui/display-context";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { useHeightVar } from "@/app/_ui/use-height-var";
import { summaryLevel, SUMMARY_NAMES } from "@/app/_ui/view-levels";
import { MAX_SUMMARY_FIELDS } from "@/lib/bases/rules";
import { countText, summaryText } from "./entry-text";
import type { Summaries } from "./request";
import type { EntryField } from "./types";

const STAYS =
  "max-md:sticky max-md:bottom-[calc(var(--phone-bar,3.5rem)+env(safe-area-inset-bottom))]";
const CELL = "border-line bg-bg border-t";

/** What the values of one column come to, and the menu to choose that. */
function Summary({
  field,
  summaries,
  hasColumn,
}: {
  field: EntryField;
  summaries: Summaries | null;
  /** The heading above it names the field, though not on a phone. */
  hasColumn: boolean;
}) {
  const { choices, options, onChange } = useDisplay()!;
  const chosen = options.summaries?.[field.id];
  const level = summaryLevel(choices, options, field.id, MAX_SUMMARY_FIELDS);
  if (!choices.summaries?.[field.id]?.length) return null;
  const found = summaries?.all[field.id];
  /** It lacks something this account may not see. */
  const isPartial = chosen !== undefined && (found?.hidden ?? 0) > 0;
  return (
    <Menu
      label={level.label}
      look="quiet"
      className={`max-w-full justify-start! px-1.5! text-left text-xs font-normal! focus-visible:-outline-offset-2 ${chosen ? "text-fg!" : "pointer-fine:opacity-0 pointer-fine:group-hover/summary:opacity-100 pointer-fine:focus-visible:opacity-100 pointer-fine:aria-expanded:opacity-100"}`}
      items={level.items}
      onSelect={(id) => {
        const next = level.select(id);
        if (next) onChange(next);
      }}
      description={
        isPartial
          ? field.type === "formula"
            ? "Einträge, deren Ergebnis für dich nicht verfügbar ist, fehlen in diesem Wert."
            : "Verknüpfungen, die du nicht sehen darfst, fehlen in diesem Wert."
          : undefined
      }
    >
      <span
        className="min-w-0 truncate"
        data-tip={chosen && `${SUMMARY_NAMES[chosen]} von ${field.name}`}
      >
        <span className={hasColumn ? "md:sr-only" : ""}>{field.name}: </span>
        {chosen ? summaryText(field, chosen, found) : "Berechnen"}
      </span>
      {isPartial && (
        <>
          <Icon name="info" className="size-3.5" />
          <span className="sr-only">, ohne Verborgenes</span>
        </>
      )}
    </Menu>
  );
}

const Count = ({ count }: { count: number }) => (
  <span className="text-muted min-h-target flex items-center px-2 text-xs whitespace-nowrap">
    {countText(count)}
  </span>
);

/** The last line of a table, which stays in sight. A phone shows only what is chosen. */
export function SummaryRow({
  count,
  lines,
  columns,
  first,
  summaries,
  gutter = false,
}: {
  /** Whether the rows begin in the margin of the page, see NameCell. */
  gutter?: boolean;
  /** Of the entries. */
  count: number;
  /** How many lines there are above it. */
  lines: number;
  /** Beside the name. */
  columns: EntryField[];
  first: EntryField;
  summaries: Summaries | null;
}) {
  const line = useRef<HTMLTableSectionElement>(null);
  useHeightVar(line, "--pinned-bar");
  const { options } = useDisplay()!;
  const cell = `${CELL} px-1 md:sticky md:bottom-0 max-md:border-0 max-md:p-0`;
  return (
    <tfoot
      ref={line}
      data-pinned
      role="rowgroup"
      className={`max-md:bg-bg max-md:border-line max-md:z-3 max-md:block max-md:border-t ${STAYS}`}
    >
      <tr
        role="row"
        aria-rowindex={lines + 2}
        className="group/summary max-md:flex max-md:flex-wrap max-md:items-center"
      >
        <th
          role="rowheader"
          scope="row"
          className={`${cell} text-left font-normal md:z-5 md:@min-[36rem]:left-0 ${gutter ? "md:before:border-line md:border-t-0 md:pl-7 md:before:absolute md:before:inset-y-0 md:before:right-0 md:before:left-6 md:before:-z-1 md:before:border-t" : ""}`}
        >
          <div className="flex min-w-0 items-center">
            <Count count={count} />
            {options.summaries?.[first.id] && (
              <Summary field={first} summaries={summaries} hasColumn />
            )}
          </div>
        </th>
        {columns.map((field) => (
          <td
            key={field.id}
            role="cell"
            className={`${cell} md:z-4 ${options.summaries?.[field.id] ? "" : "max-md:hidden"}`}
          >
            <Summary field={field} summaries={summaries} hasColumn />
          </td>
        ))}
        <td role="cell" className={`${cell} max-md:hidden md:z-4`} />
      </tr>
    </tfoot>
  );
}

/** The same below a list, where only what is chosen has a place. */
export function SummaryBar({
  count,
  fields,
  summaries,
}: {
  count: number;
  fields: EntryField[];
  summaries: Summaries | null;
}) {
  const line = useRef<HTMLDivElement>(null);
  useHeightVar(line, "--pinned-bar");
  const { options } = useDisplay()!;
  return (
    <div
      ref={line}
      data-pinned
      className={`${CELL} z-3 flex flex-wrap items-center md:sticky md:bottom-0 ${STAYS}`}
    >
      <Count count={count} />
      {fields
        .filter(({ id }) => options.summaries?.[id])
        .map((field) => (
          <Summary
            key={field.id}
            field={field}
            summaries={summaries}
            hasColumn={false}
          />
        ))}
    </div>
  );
}
