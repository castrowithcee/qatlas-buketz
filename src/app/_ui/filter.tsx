"use client";

import { useState } from "react";
import { Button } from "./button";
import { controlClass } from "./choice";
import { DateField } from "./date-field";
import type { PeopleChoice } from "./people-search";
import type { SignKind } from "./symbol";
import type { ValueChoice } from "./value-options";

export type FilterGroup = {
  id: string;
  name: string;
  options: ValueChoice[];
  /** The options are the accounts whose names are known, apart from those for oneself and nobody. All others are searched. */
  people?: Omit<PeopleChoice, "known">;
  /** What the options are, if they have a symbol. */
  kind?: SignKind;
  /** Only one value applies. */
  single?: boolean;
  /** Also takes typed values besides its options. */
  input?: "text" | "number" | "date";
  /** A typed date means all up to it. */
  until?: boolean;
};

/** Chosen option ids per group; an empty or missing group does not filter. */
export type FilterValue = Record<string, string[]>;

/** Free entry of a value; taken on Enter, on leaving the field and by the button. */
export function TypedValue({
  group,
  onAdd,
}: {
  group: FilterGroup;
  onAdd: (value: string) => void;
}) {
  const [text, setText] = useState("");
  if (group.input === "date") {
    // One that is picked or typed is complete, and is taken at once.
    return (
      <DateField
        label={`${group.name}: eigener Wert`}
        hideLabel
        value=""
        onChange={({ target }) => target.value && onAdd(target.value)}
      />
    );
  }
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
