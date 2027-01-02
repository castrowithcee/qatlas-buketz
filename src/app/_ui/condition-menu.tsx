"use client";

import { OptionSign } from "./option-sign";
import { useState, type ReactNode } from "react";
import { filterConditions, type BaseFilter } from "@/lib/bases/entry-filter";
import { MAX_CONDITION_VALUES, MAX_CONDITIONS } from "@/lib/bases/rules";
import {
  comparisonName,
  conditionAt,
  conditionOf,
  NO_CONDITIONS,
  placeOf,
  readComparison,
  setCondition,
  takesSeveral,
  takesValues,
  typedValue,
  valueName,
  type Comparison,
  type ConditionField,
  type ConditionPlace,
  type ConditionValue,
} from "./conditions";
import { TypedValue } from "./filter";
import { ME } from "./display-options";
import { BACK } from "./filter-level";
import { Menu, type MenuItem } from "./menu";
import { peopleItems, usePeopleSearch } from "./people-search";

type Draft = { comparison: Comparison; values: ConditionValue[] };

export type ConditionsProps = {
  fields: ConditionField[];
  filter: BaseFilter;
  /** Takes effect at once. */
  onFilter: (next: BaseFilter) => void;
};

/**
 * One condition of a filter as the content of a menu: its comparison and values, for a new one first
 * the field. A choice takes effect as soon as the condition has a value.
 */
export function useConditionLevel({
  fields,
  filter,
  onFilter,
  place,
  only,
  isOpen = true,
  onNest,
}: ConditionsProps & {
  place: ConditionPlace;
  /** The field of a new condition, for a menu that is about this one alone. */
  only?: string;
  /** People are only searched while the menu is open. */
  isOpen?: boolean;
  /** Leads to what connects the conditions. */
  onNest?: () => void;
}) {
  const [chosen, setChosen] = useState<string>();
  /** Where the new condition stands, once it does. */
  const [added, setAdded] = useState<ConditionPlace>();
  const [draft, setDraft] = useState<Draft>();
  const at = added ?? place;
  const found = conditionAt(filter, at);
  const isNew = place.at === null;
  const field = fields.find(
    ({ id }) => id === (only ?? (isNew ? chosen : found?.fieldId)),
  );
  const condition = found?.fieldId === field?.id ? found : undefined;
  const now: Draft =
    draft ??
    (condition
      ? readComparison(condition)
      : { comparison: field?.comparisons[0] ?? "empty", values: [] });
  const isOfPeople = field?.people !== undefined && takesValues(now.comparison);
  const search = usePeopleSearch(
    isOpen && isOfPeople
      ? { ...field.people!, known: accountsOf(field) }
      : null,
    {
      // A stored filter can compare with nothing beside them.
      fixed: now.values.includes(null)
        ? [...OWN, { id: NOTHING, name: valueName(field!, null) }]
        : OWN,
      chosen: now.values.map(String),
    },
  );
  /** Whether somebody is being looked for. Enter then takes the first one, so nothing else may stand before. */
  const [isTyped, setTyped] = useState(false);
  const lookup = isOfPeople
    ? {
        ...search.lookup,
        search(text: string) {
          setTyped(text.trim() !== "");
          search.lookup.search(text);
        },
      }
    : undefined;

  function reset() {
    setChosen(undefined);
    setAdded(undefined);
    setDraft(undefined);
  }
  function put(next: Draft) {
    setDraft(next);
    const complete = conditionOf(field!.id, next.comparison, next.values);
    if (!complete) return;
    const where = condition ? at : placeOf(filter, place);
    setAdded(isNew ? where : undefined);
    onFilter(setCondition(filter, where, complete));
  }
  const drop = () => onFilter(setCondition(filter, at, null));
  /** Values of the draft, of which some comparisons take only one. */
  const withValue = (value: ConditionValue) =>
    put({
      ...now,
      values: !takesSeveral(now.comparison)
        ? [value]
        : now.values.includes(value)
          ? now.values.filter((one) => one !== value)
          : [...now.values, value].slice(-MAX_CONDITION_VALUES),
    });

  const values: ConditionValue[] = field
    ? [
        ...field.options.map(({ value }) => value),
        ...now.values.filter(
          (value) => !field.options.some((one) => one.value === value),
        ),
      ]
    : [];
  const items: MenuItem[] = field
    ? [
        // Also what the API can store and the menu does not offer.
        ...(lookup && isTyped
          ? []
          : [...new Set([...field.comparisons, now.comparison])]
        ).map((id) => ({
          id: `comparison:${id}`,
          label: comparisonName(field.kind, id),
          // A preset that needs no value does not hold before it is chosen.
          checked:
            now.comparison === id &&
            (takesValues(id) || condition !== undefined),
          keep: true,
          group: field.name,
        })),
        ...(isOfPeople
          ? peopleItems(search, now.values.map(String), {
              toggle: takesSeveral(now.comparison),
              keep: true,
              group: "Wert",
            }).map((item) => ({ ...item, id: `value:${item.id}` }))
          : []),
        ...(takesValues(now.comparison) && !isOfPeople
          ? values.map((value, index) => ({
              id: `value:${index}`,
              label: valueName(field, value),
              sign: signOf(field, value),
              checked: now.values.includes(value),
              toggle: takesSeveral(now.comparison),
              keep: true,
              group: "Wert",
            }))
          : []),
        ...(condition
          ? [
              {
                id: "remove",
                label: "Bedingung entfernen",
                icon: "close" as const,
                separated: true,
              },
            ]
          : []),
        ...(isNew || only
          ? [
              {
                id: BACK,
                label: only ? "Zurück" : "Alle Felder",
                icon: "back" as const,
                keep: true,
                separated: !condition,
              },
            ]
          : []),
      ]
    : [
        ...fields.map(({ id, name, icon }) => ({
          id: `field:${id}`,
          label: name,
          icon,
          more: true,
          disabled: filterConditions(filter).length >= MAX_CONDITIONS,
          group: "Filtern nach",
        })),
        ...(onNest
          ? [
              {
                id: "nest",
                label: "Bedingungen mit „und“ und „oder“",
                icon: "layers" as const,
                separated: true,
              },
            ]
          : []),
        ...(onNest && filter.conditions.length > 0
          ? [
              {
                id: "clear",
                label: "Alle Filter entfernen",
                icon: "close" as const,
              },
            ]
          : []),
      ];

  function select(id: string) {
    if (id === "nest") return onNest!();
    if (id === "clear") return onFilter(NO_CONDITIONS);
    if (id === BACK) return leave();
    if (id === "remove") return drop();
    const [kind, ...rest] = id.split(":");
    const key = rest.join(":");
    if (kind === "field") setChosen(key);
    else if (kind === "value" && isOfPeople) {
      search.note(key);
      withValue(key === NOTHING ? null : key);
    } else if (kind === "value") withValue(values[Number(key)]!);
    else {
      const comparison = key as Comparison;
      put({
        comparison,
        values: takesSeveral(comparison)
          ? now.values
          : takesValues(comparison)
            ? now.values.filter((value) => value !== null).slice(0, 1)
            : [],
      });
    }
  }

  /** Once the menu is closed. A condition that lost its last value ends with it. */
  function leave() {
    const isLeft =
      condition &&
      draft &&
      !conditionOf(condition.fieldId, draft.comparison, draft.values);
    if (isLeft) drop();
    reset();
  }

  return {
    label: field && `Filter: ${field.name}`,
    items,
    lookup,
    select,
    leave,
    footer: field && field.kind !== "choice" && takesValues(now.comparison) && (
      <TypedValue
        key={`${field.id}:${now.comparison}`}
        group={{
          id: field.id,
          name: field.name,
          input: field.kind,
          options: [],
        }}
        onAdd={(text) => {
          const value = typedValue(field.kind, text);
          if (value !== null && !now.values.includes(value)) {
            withValue(value);
          }
        }}
      />
    ),
  };
}

/** What stands before a value, like where it is chosen for an entry. */
function signOf(field: ConditionField, value: ConditionValue) {
  const option = field.options.find((one) => one.value === value);
  return (
    option?.color && <OptionSign color={option.color} icon={option.icon} />
  );
}

const OWN = [{ id: ME, name: "Ich" }];
const NOTHING = String(null);
const accountsOf = ({ options }: ConditionField) =>
  options
    .filter(({ value }) => value !== ME)
    .map(({ value, name }) => ({ id: String(value), name }));

/** The menu of one condition, or of a new one. */
export function ConditionMenu({
  label = "Filter",
  onToggle,
  className,
  children,
  ...condition
}: Omit<Parameters<typeof useConditionLevel>[0], "only" | "isOpen"> & {
  /** Of the menu before a field is chosen. */
  label?: string;
  onToggle?: (isOpen: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [isOpen, setOpen] = useState(false);
  const level = useConditionLevel({ ...condition, isOpen });
  return (
    <Menu
      label={level.label ?? label}
      look="quiet"
      className={className}
      items={level.items}
      onSelect={level.select}
      searchable
      lookup={level.lookup}
      onToggle={(isOpen) => {
        setOpen(isOpen);
        if (!isOpen) level.leave();
        onToggle?.(isOpen);
      }}
      footer={level.footer}
    >
      {children}
    </Menu>
  );
}
