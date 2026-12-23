"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, buttonClass } from "./button";
import { Check, controlClass } from "./choice";
import { Icon } from "./icons";
import { Sheet } from "./sheet";

export type FilterGroup = {
  id: string;
  name: string;
  options: { id: string; name: string }[];
  /** Only one value applies. */
  single?: boolean;
  /** Also takes typed values besides its options. */
  input?: "text" | "number" | "date";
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

const shown = (input: FilterGroup["input"], value: string) =>
  input === "date"
    ? value.split("-").reverse().join(".")
    : input === "number"
      ? value.replace(".", ",")
      : value;

/** Free entry of a value; taken on Enter, on leaving the field and by the button. */
function TypedValue({
  group,
  onAdd,
}: {
  group: FilterGroup;
  onAdd: (value: string) => void;
}) {
  const [text, setText] = useState("");
  const add = () => {
    if (text.trim() === "") return;
    onAdd(text.trim());
    setText("");
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type={group.input}
        step={group.input === "number" ? "any" : undefined}
        aria-label={`${group.name}: eigener Wert`}
        autoComplete="off"
        value={text}
        className={`${controlClass} flex-1 basis-32`}
        onChange={(event) => setText(event.target.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
      />
      <Button aria-label={`${group.name}: Wert hinzufügen`} onClick={add}>
        Hinzufügen
      </Button>
    </div>
  );
}

/** One fieldset per group: checkboxes, radios for a single choice, typed values where allowed. */
export function FilterFields({ groups, value, onChange }: FilterProps) {
  return groups.map((group) => {
    const chosen = value[group.id] ?? [];
    const options = [
      ...group.options,
      ...chosen
        .filter((id) => !group.options.some((option) => option.id === id))
        .map((id) => ({ id, name: shown(group.input, id) })),
    ];
    const set = (ids: string[]) => onChange({ ...value, [group.id]: ids });
    return (
      <fieldset key={group.id} className="min-w-0">
        <legend className="max-w-full text-sm font-semibold wrap-anywhere">
          {group.name}
        </legend>
        {group.single && (
          <label className="min-h-target flex items-center gap-3 text-sm">
            <input
              type="radio"
              name={group.id}
              className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
              checked={chosen.length === 0}
              onChange={() => set([])}
            />
            Alle
          </label>
        )}
        {options.map((option) =>
          group.single ? (
            <label
              key={option.id}
              className="min-h-target flex items-center gap-3 text-sm"
            >
              <input
                type="radio"
                name={group.id}
                value={option.id}
                className="accent-accent size-5 min-h-0 min-w-0 shrink-0"
                checked={chosen.includes(option.id)}
                onChange={() => set([option.id])}
              />
              <span className="min-w-0 break-words">{option.name}</span>
            </label>
          ) : (
            <Check
              key={option.id}
              name={group.id}
              value={option.id}
              checked={chosen.includes(option.id)}
              onChange={(event) =>
                event.target.checked
                  ? set([...chosen, option.id])
                  : onChange(without(value, group.id, option.id))
              }
            >
              {option.name}
            </Check>
          ),
        )}
        {group.input && (
          <TypedValue
            group={group}
            onAdd={(typed) =>
              set(group.single ? [typed] : [...new Set([...chosen, typed])])
            }
          />
        )}
      </fieldset>
    );
  });
}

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
          <FilterFields groups={groups} value={value} onChange={onChange} />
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

/** Like FilterChips for filters that live in the address: each entry links to the list without it. */
export function FilterLinks({
  items,
}: {
  items: { key: string; name: string; href: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Aktive Filter">
      {items.map(({ key, name, href }) => (
        <li key={key} className="max-w-full">
          <Link
            href={href}
            scroll={false}
            aria-label={`Filter ${name} entfernen`}
            className={`${buttonClass()} text-sm`}
          >
            <span className="min-w-0 break-words">{name}</span>
            <Icon name="close" className="size-3" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
