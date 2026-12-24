"use client";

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
import { BACK } from "./filter-level";
import { Menu, type MenuItem } from "./menu";

type Draft = { comparison: Comparison; values: ConditionValue[] };

export type ConditionsProps = {
  fields: ConditionField[];
  filter: BaseFilter;
  /** Takes effect at once. */
  onFilter: (next: BaseFilter) => void;
};

/**
 * One condition of a filter: its comparison and values, for a new one first the field. A choice
 * takes effect as soon as the condition has a value; one that lost its last value ends with the menu.
 */
export function ConditionMenu({
  fields,
  filter,
  onFilter,
  place,
  label = "Filter",
  onNest,
  onToggle,
  className,
  children,
}: ConditionsProps & {
  place: ConditionPlace;
  /** Of the menu before a field is chosen. */
  label?: string;
  /** Leads to what connects the conditions. */
  onNest?: () => void;
  onToggle?: (isOpen: boolean) => void;
  className?: string;
  children: ReactNode;
}) {
  const [chosen, setChosen] = useState<string>();
  /** Where the new condition stands, once it does. */
  const [added, setAdded] = useState<ConditionPlace>();
  const [draft, setDraft] = useState<Draft>();
  const at = added ?? place;
  const found = conditionAt(filter, at);
  const isNew = place.at === null;
  const field = fields.find(
    ({ id }) => id === (isNew ? chosen : found?.fieldId),
  );
  const condition = found?.fieldId === field?.id ? found : undefined;
  const now: Draft =
    draft ??
    (condition
      ? readComparison(condition)
      : { comparison: field?.comparisons[0] ?? "empty", values: [] });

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
        ...[...new Set([...field.comparisons, now.comparison])].map((id) => ({
          id: `comparison:${id}`,
          label: comparisonName(field.kind, id),
          // A preset that needs no value does not hold before it is chosen.
          checked:
            now.comparison === id &&
            (takesValues(id) || condition !== undefined),
          keep: true,
          group: field.name,
        })),
        ...(takesValues(now.comparison)
          ? values.map((value, index) => ({
              id: `value:${index}`,
              label: valueName(field, value),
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
        ...(isNew
          ? [
              {
                id: BACK,
                label: "Alle Felder",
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
    if (id === BACK) return reset();
    if (id === "remove") return drop();
    const [kind, ...rest] = id.split(":");
    const key = rest.join(":");
    if (kind === "field") setChosen(key);
    else if (kind === "value") withValue(values[Number(key)]!);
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

  return (
    <Menu
      label={field ? `Filter: ${field.name}` : label}
      look="quiet"
      className={className}
      items={items}
      onSelect={select}
      searchable
      onToggle={(isOpen) => {
        if (!isOpen) {
          const isLeft =
            condition &&
            draft &&
            !conditionOf(condition.fieldId, draft.comparison, draft.values);
          if (isLeft) drop();
          reset();
        }
        onToggle?.(isOpen);
      }}
      footer={
        field &&
        field.kind !== "choice" &&
        takesValues(now.comparison) && (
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
        )
      }
    >
      {children}
    </Menu>
  );
}
