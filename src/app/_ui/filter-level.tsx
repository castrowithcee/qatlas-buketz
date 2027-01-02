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
import type { Lookup } from "./option";
import { peopleItems, usePeopleSearch } from "./people-search";
import { Sign } from "./symbol";
import { valueOptions } from "./value-options";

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

const VALUE = "value:";
const isFixed = ({ id }: { id: string }) => id === ME || id === NOBODY;

/** The values of one filter as a level of a menu; null without a filter for the field. */
export function useFilterLevel<Options extends DisplayOptions>({
  choices,
  options,
  onChange,
  field,
  isOpen = true,
  back,
}: {
  choices: DisplayChoices;
  options: Options;
  onChange: (next: Options) => void;
  field: string | undefined;
  /** People are only searched while the menu is open. */
  isOpen?: boolean;
  /** Names the item that leads back; what it does is up to the menu. */
  back?: string;
}): {
  label: string;
  items: MenuItem[];
  select: (id: string) => void;
  footer: ReactNode;
  lookup?: Lookup;
} | null {
  const group = choices.filters.find(({ id }) => id === field);
  const chosen = (group && options.filters[group.id]) ?? [];
  const people = usePeopleSearch(
    group?.people && isOpen ? { ...group.people, known: group.options } : null,
    { fixed: group?.options.filter(isFixed), chosen },
  );
  if (!group) return null;
  const set = (values: string[]) =>
    onChange(setFilter(options, group.id, values));
  const values = [
    ...group.options.map(({ id }) => id),
    ...chosen.filter((id) => !group.options.some((one) => one.id === id)),
  ];
  // Entries look like the value they stand for.
  const looks = new Map(
    valueOptions(group.options).map((option) => [option.id, option]),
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
      ...(group.people
        ? peopleItems(people, chosen, {
            toggle: true,
            keep: true,
            group: group.name,
          }).map((item) => ({ ...item, id: VALUE + item.id }))
        : values.map((value) => ({
            id: VALUE + value,
            label: looks.get(value)?.look || filterValueName(group, value),
            text: filterValueName(group, value),
            sign: group.kind && <Sign kind={group.kind} id={value} />,
            checked: chosen.includes(value),
            toggle: !group.single,
            keep: true,
            group:
              group.options.find(({ id }) => id === value)?.group ?? group.name,
          }))),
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
      const value = id.slice(VALUE.length);
      if (group.people) people.note(value);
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
    lookup: group.people && people.lookup,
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
