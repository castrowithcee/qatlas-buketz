"use client";

import { Fragment, useState } from "react";
import {
  isFilterGroup,
  type BaseCondition,
  type BaseFilter,
  type BaseFilterGroup,
} from "@/lib/bases/entry-filter";
import type { BaseMatch } from "@/lib/bases/rules";
import { Button } from "./button";
import { FilterChip } from "./chip";
import { Select } from "./choice";
import { ConditionMenu, type ConditionsProps } from "./condition-menu";
import {
  conditionText,
  MATCH_WORDS,
  setCondition,
  setMatch,
  withoutPart,
  type ConditionField,
  type ConditionPlace,
} from "./conditions";
import { Icon } from "./icons";
import { Sheet } from "./sheet";

const wordsOf = (fields: ConditionField[], condition: BaseCondition) => {
  const field = fields.find(({ id }) => id === condition.fieldId);
  return field && { field, text: conditionText(field, condition) };
};

/** A set condition: its field and what it asks for. A click changes it. */
function ConditionChip({
  condition,
  place,
  ...props
}: ConditionsProps & { condition: BaseCondition; place: ConditionPlace }) {
  const words = wordsOf(props.fields, condition);
  if (!words) return null;
  const { field, text } = words;
  return (
    <FilterChip
      removeLabel={`Filter ${field.name}: ${text} entfernen`}
      onRemove={() => props.onFilter(setCondition(props.filter, place, null))}
    >
      <ConditionMenu {...props} place={place} className="min-w-0 px-2!">
        <Icon name={field.icon} className="size-3.5" />
        <span className="text-muted">{field.name} </span>
        <span className="text-fg max-w-64 truncate">{text}</span>
      </ConditionMenu>
    </FilterChip>
  );
}

/** A group in one line, such as "Art Buch oder Preis bis 11". */
const groupText = (fields: ConditionField[], group: BaseFilterGroup) =>
  group.conditions
    .flatMap((condition) => wordsOf(fields, condition) ?? [])
    .map(({ field, text }) => `${field.name} ${text}`)
    .join(` ${MATCH_WORDS[group.match]} `);

const NEW = { group: null, at: null };

/** The set conditions beside each other, with the word that connects them, and a way to add one. */
export function ConditionChips({
  onNest,
  ...props
}: ConditionsProps & {
  /** Opens the sheet, which alone changes groups. */
  onNest: () => void;
}) {
  const { fields, filter, onFilter } = props;
  const other: BaseMatch = filter.match === "all" ? "any" : "all";
  return (
    <>
      {filter.conditions.map((part, at) => (
        // A condition has no id, and its menu has to stay while it changes.
        <Fragment key={at}>
          {at === 1 && (
            <Button
              look="quiet"
              className="shrink-0 px-1.5! text-sm"
              title={`Alle Bedingungen mit „${MATCH_WORDS[other]}“ verbinden`}
              onClick={() => onFilter({ ...filter, match: other })}
            >
              {MATCH_WORDS[filter.match]}
            </Button>
          )}
          {at > 1 && (
            <span className="text-muted shrink-0 px-1.5 text-sm">
              {MATCH_WORDS[filter.match]}
            </span>
          )}
          {isFilterGroup(part) ? (
            <FilterChip
              removeLabel={`Gruppe ${groupText(fields, part)} entfernen`}
              onRemove={() => onFilter(withoutPart(filter, at))}
            >
              <Button
                look="quiet"
                aria-haspopup="dialog"
                className="min-w-0 px-2!"
                onClick={onNest}
              >
                <Icon name="layers" className="size-3.5" />
                <span className="text-fg max-w-80 truncate">
                  {groupText(fields, part)}
                </span>
              </Button>
            </FilterChip>
          ) : (
            <ConditionChip
              {...props}
              condition={part}
              place={{ group: null, at }}
            />
          )}
        </Fragment>
      ))}
      <ConditionMenu
        {...props}
        place={NEW}
        onNest={onNest}
        label="Filter hinzufügen"
        className="shrink-0"
      >
        <Icon name="plus" />
        Filter
      </ConditionMenu>
    </>
  );
}

const MATCHES = [
  { id: "all", name: "Alle treffen zu (und)" },
  { id: "any", name: "Eine genügt (oder)" },
];

/** What connects the conditions, and the groups among them. */
export function ConditionSheet({
  onClose,
  ...props
}: ConditionsProps & { onClose: () => void }) {
  const { filter, onFilter } = props;
  /** A group begins with its first condition, until then only here. */
  const [adding, setAdding] = useState(false);
  const groups = filter.conditions.flatMap((part, at) =>
    isFilterGroup(part) ? [{ part, at }] : [],
  );
  const connected = (group: number | null, match: BaseMatch, label: string) => (
    <Select
      label={label}
      options={MATCHES}
      value={match}
      onChange={({ target }) =>
        onFilter(setMatch(filter, group, target.value as BaseMatch))
      }
    />
  );
  const conditions = (part: BaseFilter | BaseFilterGroup, of: number | null) =>
    part.conditions.map(
      (condition, at) =>
        !isFilterGroup(condition) && (
          <li key={at} className="flex max-w-full">
            <ConditionChip
              {...props}
              condition={condition}
              place={{ group: of, at }}
            />
          </li>
        ),
    );
  const add = (group: number | null, onAdded?: () => void) => (
    <ConditionMenu
      {...props}
      onFilter={(next) => {
        onFilter(next);
        onAdded?.();
      }}
      place={{ group, at: null }}
      label="Bedingung hinzufügen"
      className="self-start"
    >
      <Icon name="plus" />
      Bedingung
    </ConditionMenu>
  );
  const list = "flex flex-col items-start gap-2";
  // The group keeps its place in the list while it gets its first condition.
  const shown = [
    ...groups.map(({ part, at }) => ({ part: part as BaseFilterGroup, at })),
    ...(adding && filter.conditions.length > 0
      ? [{ part: null, at: filter.conditions.length }]
      : []),
  ];
  return (
    <Sheet title="Bedingungen verbinden" onClose={onClose}>
      {connected(null, filter.match, "Bedingungen und Gruppen")}
      <ul aria-label="Bedingungen" className={list}>
        {conditions(filter, null)}
      </ul>
      {add(null)}
      {shown.map(({ part, at }, n) => (
        <section
          key={`group-${n}`}
          aria-label={`Gruppe ${n + 1}`}
          className="border-control rounded-box flex flex-col gap-3 border p-3"
        >
          {part && connected(at, part.match, `Gruppe ${n + 1}`)}
          {part && <ul className={list}>{conditions(part, at)}</ul>}
          {!part && (
            <p className="text-muted text-sm">
              Wähle die erste Bedingung der Gruppe.
            </p>
          )}
          {add(at, part ? undefined : () => setAdding(false))}
          <Button
            look="quiet"
            icon="trash"
            className="self-start"
            onClick={() =>
              part ? onFilter(withoutPart(filter, at)) : setAdding(false)
            }
          >
            Gruppe entfernen
          </Button>
        </section>
      ))}
      <Button
        icon="plus"
        className="self-start"
        disabled={adding || filter.conditions.length === 0}
        onClick={() => setAdding(true)}
      >
        Gruppe
      </Button>
    </Sheet>
  );
}
