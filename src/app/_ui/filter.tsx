"use client";

import { useState } from "react";
import { Button } from "./button";
import { Check } from "./choice";
import { Icon } from "./icons";
import { Sheet } from "./sheet";

export type FilterGroup = {
  id: string;
  name: string;
  options: { id: string; name: string }[];
};

/** Chosen option ids per group; an empty or missing group does not filter. */
export type FilterValue = Record<string, string[]>;

type FilterProps = {
  groups: FilterGroup[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
};

const without = (value: FilterValue, group: string, option: string) => ({
  ...value,
  [group]: (value[group] ?? []).filter((id) => id !== option),
});

/** Button that opens the sheet with all filters. */
export function FilterButton({ groups, value, onChange }: FilterProps) {
  const [open, setOpen] = useState(false);
  const count = Object.values(value).flat().length;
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
                Fertig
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
                  name={group.id}
                  value={option.id}
                  checked={value[group.id]?.includes(option.id) ?? false}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? {
                            ...value,
                            [group.id]: [...(value[group.id] ?? []), option.id],
                          }
                        : without(value, group.id, option.id),
                    )
                  }
                >
                  {option.name}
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
export function FilterChips({ groups, value, onChange }: FilterProps) {
  const active = groups.flatMap((group) =>
    group.options
      .filter((option) => value[group.id]?.includes(option.id))
      .map((option) => ({ group, option })),
  );
  if (active.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Aktive Filter">
      {active.map(({ group, option }) => (
        <li key={`${group.id}:${option.id}`} className="max-w-full">
          <Button
            aria-label={`Filter ${group.name}: ${option.name} entfernen`}
            className="text-sm"
            onClick={() => onChange(without(value, group.id, option.id))}
          >
            <span className="min-w-0 break-words">
              {group.name}: {option.name}
            </span>
            <Icon name="close" className="size-3" />
          </Button>
        </li>
      ))}
    </ul>
  );
}
