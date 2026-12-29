import type { ReactNode } from "react";
import {
  filterValueName,
  type DisplayChoices,
  type DisplayOptions,
} from "./display-options";
import { TypedValue, type FilterGroup } from "./filter";
import type { MenuItem } from "./menu";
import { Status } from "./status";
import { Sign } from "./symbol";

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
        ...labelled(group, value),
        sign: group.kind && <Sign kind={group.kind} id={value} />,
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

function labelled(group: FilterGroup, value: string) {
  const name = filterValueName(group, value);
  const look = group.options.find(({ id }) => id === value)?.status;
  return look
    ? { label: <Status name={name} {...look} />, text: name }
    : { label: name };
}
