import type { ReactNode } from "react";
import {
  filterValueName,
  ME,
  NOBODY,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { TypedValue } from "./filter";
import type { MenuItem } from "./menu";
import { Sign } from "./symbol";
import { personOptions, valueOptions } from "./value-options";

/** The item that leads from the values back to where the field was chosen. */
export const BACK = "back";

export const setFilter = <Options extends DisplayOptions>(
  options: Options,
  key: string,
  values: string[],
): Options => {
  const filters = { ...options.filters };
  if (values.length > 0) filters[key] = values;
  else delete filters[key];
  return { ...options, filters };
};

/** The values of one filter as a level of a menu; null without a filter for the field. */
export function filterLevel<Options extends DisplayOptions>({
  choices,
  options,
  onChange,
  field,
  back,
}: {
  choices: DisplayChoices;
  options: Options;
  onChange: (next: Options) => void;
  field: string | undefined;
  /** Names the item that leads back; what it does is up to the menu. */
  back?: string;
}): {
  label: string;
  items: MenuItem[];
  select: (id: string) => void;
  footer: ReactNode;
} | null {
  const group = choices.filters.find(({ id }) => id === field);
  if (!group) return null;
  const chosen = options.filters[group.id] ?? [];
  const set = (values: string[]) =>
    onChange(setFilter(options, group.id, values));
  const values = [
    ...group.options.map(({ id }) => id),
    ...chosen.filter((id) => !group.options.some((one) => one.id === id)),
  ];
  // Entries look like the value they stand for.
  const looks = new Map(
    (group.isPeople
      ? personOptions(
          group.options.filter(({ id }) => id !== ME && id !== NOBODY),
        )
      : valueOptions(group.options)
    ).map((option) => [option.id, option]),
  );
  return {
    label: `Filter: ${group.name}`,
    items: [
      ...(group.single
        ? [
            {
              id: "all",
              label: "Alle",
              checked: chosen.length === 0,
              keep: true,
              group: group.name,
            },
          ]
        : []),
      ...values.map((value) => ({
        id: `value:${value}`,
        label: looks.get(value)?.look || filterValueName(group, value),
        text: filterValueName(group, value),
        sign: group.kind ? (
          <Sign kind={group.kind} id={value} />
        ) : (
          looks.get(value)?.sign
        ),
        checked: chosen.includes(value),
        toggle: !group.single,
        keep: true,
        group: group.name,
      })),
      ...(chosen.length > 0
        ? [
            {
              id: "remove",
              label: "Filter entfernen",
              icon: "close" as const,
              separated: true,
            },
          ]
        : []),
      ...(back
        ? [
            {
              id: BACK,
              label: back,
              icon: "back" as const,
              keep: true,
              separated: chosen.length === 0,
            },
          ]
        : []),
    ],
    select(id) {
      const value = id.slice("value:".length);
      set(
        id === "remove" || id === "all"
          ? []
          : group.single
            ? [value]
            : chosen.includes(value)
              ? chosen.filter((one) => one !== value)
              : [...chosen, value],
      );
    },
    footer: group.input && (
      <TypedValue
        key={group.id}
        group={group}
        onAdd={(typed) =>
          set(group.single ? [typed] : [...new Set([...chosen, typed])])
        }
      />
    ),
  };
}
