"use client";

import { useState } from "react";
import { Button } from "./button";
import type { StatusLook } from "./status";
import { controlClass } from "./choice";
import type { SignKind } from "./symbol";

export type FilterGroup = {
  id: string;
  name: string;
  /** `status`: of a status, which shows as its label. */
  options: { id: string; name: string; status?: StatusLook }[];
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
