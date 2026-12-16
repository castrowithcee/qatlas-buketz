"use client";

import { useState, type ReactNode } from "react";
import { Button } from "./button";
import { Check } from "./choice";
import { Icon } from "./icons";
import { Sheet } from "./sheet";

export interface FilterGroup {
  id: string;
  name: string;
  options: { id: string; name: string; label?: ReactNode }[];
}

/** Chosen option ids per group; an empty or missing group does not filter. */
export type FilterValue = Record<string, string[]>;

export function FilterButton({
  groups,
  value,
  onChange,
}: {
  groups: FilterGroup[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
}) {
  const [open, setOpen] = useState(false);
  const count = Object.values(value).flat().length;
  const toggle = (group: string, option: string, on: boolean) =>
    onChange({
      ...value,
      [group]: on
        ? [...(value[group] ?? []), option]
        : (value[group] ?? []).filter((id) => id !== option),
    });
  return (
    <>
      <Button icon="filter" onClick={() => setOpen(true)}>
        Filter{count > 0 && ` (${count})`}
      </Button>
      {open && (
        <Sheet
          title="Filter"
          onClose={() => setOpen(false)}
          footer={
            <>
              <Button
                look="quiet"
                disabled={count === 0}
                onClick={() => onChange({})}
              >
                Zurücksetzen
              </Button>
              <Button look="primary" onClick={() => setOpen(false)}>
                Anwenden
              </Button>
            </>
          }
        >
          {groups.map((group) => (
            <fieldset key={group.id}>
              <legend className="text-sm font-semibold">{group.name}</legend>
              {group.options.map((option) => (
                <Check
                  key={option.id}
                  checked={(value[group.id] ?? []).includes(option.id)}
                  onChange={(on) => toggle(group.id, option.id, on)}
                >
                  {option.label ?? option.name}
                </Check>
              ))}
            </fieldset>
          ))}
        </Sheet>
      )}
    </>
  );
}

/** The active filters, each removable on its own. */
export function FilterChips({
  groups,
  value,
  onChange,
}: {
  groups: FilterGroup[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
}) {
  const active = groups.flatMap((group) =>
    group.options
      .filter((option) => value[group.id]?.includes(option.id))
      .map((option) => ({ group, option })),
  );
  if (active.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Aktive Filter">
      {active.map(({ group, option }) => (
        <li key={`${group.id}:${option.id}`}>
          <button
            type="button"
            aria-label={`Filter ${group.name}: ${option.name} entfernen`}
            onClick={() =>
              onChange({
                ...value,
                [group.id]: (value[group.id] ?? []).filter(
                  (id) => id !== option.id,
                ),
              })
            }
            className="bg-active flex items-center gap-2 rounded-md px-3 text-sm"
          >
            {option.name}
            <Icon name="close" className="size-3" />
          </button>
        </li>
      ))}
    </ul>
  );
}
