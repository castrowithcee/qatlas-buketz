"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { FormulaPlace } from "@/lib/formulas";
import { controlClass } from "../choice";
import { ChoiceOption } from "./choice-option";
import { choiceGroups, type Choice } from "./suggest";

/** All fields and functions to choose from, with a search that holds the focus and moves through them. */
export function ChoiceList({
  place,
  fieldId,
  variables,
  part,
  onChoose,
  onPoint,
  explanation,
}: {
  place: FormulaPlace;
  fieldId: string | null;
  /** Those that can be used where the cursor is. */
  variables: string[];
  part: "all" | "fields" | "functions";
  onChoose: (choice: Choice) => void;
  /** The one that the mouse or the arrow keys are at. */
  onPoint: (choice: Choice | null) => void;
  /** Of what is pointed at, or stands at the cursor. */
  explanation: ReactNode;
}) {
  const id = useId();
  const list = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState("");
  const [moved, setMoved] = useState<string | null>(null);
  const { fields, functions, best } = choiceGroups(
    place,
    fieldId,
    variables,
    search,
  );
  const groups = [
    ...(part === "functions" ? [] : fields),
    ...(part === "fields" ? [] : functions),
  ];
  const choices = groups.flatMap((group) => group.choices);
  const indexOf = (key: string | null) =>
    choices.findIndex((choice) => choice.key === key);
  const active = [indexOf(moved), indexOf(best), search.trim() ? 0 : -1].find(
    (index) => index >= 0,
  );
  const isEmpty = choices.length === 0;
  const optionId = (index: number) => `${id}-${index}`;

  useEffect(() => {
    if (moved === null) return;
    list
      .current!.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [moved]);

  function press(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (isEmpty) return;
      const { length } = choices;
      const next =
        event.key === "ArrowDown"
          ? ((active ?? -1) + 1) % length
          : ((active ?? length) - 1 + length) % length;
      setMoved(choices[next]!.key);
      onPoint(choices[next]!);
    } else if (event.key === "Enter") {
      if (active !== undefined && !isEmpty) onChoose(choices[active]!);
    } else if (event.key === "Escape" && search !== "") {
      // Not the sheet around it.
      event.stopPropagation();
      setSearch("");
      setMoved(null);
    } else return;
    event.preventDefault();
  }

  return (
    <>
      <input
        role="combobox"
        aria-label="Feld oder Funktion suchen"
        placeholder="Feld oder Funktion suchen"
        aria-expanded={!isEmpty}
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={
          active === undefined || isEmpty ? undefined : optionId(active)
        }
        autoComplete="off"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setMoved(null);
          onPoint(null);
        }}
        onKeyDown={press}
        onBlur={() => {
          setMoved(null);
          onPoint(null);
        }}
        className={`${controlClass} shrink-0`}
      />
      <div
        ref={list}
        id={id}
        role="listbox"
        aria-label="Felder und Funktionen"
        onMouseDown={(event) => event.preventDefault()}
        onPointerLeave={() => onPoint(null)}
        className="min-[50rem]:max-h-[20.625rem] min-[50rem]:min-h-30 min-[50rem]:flex-1 min-[50rem]:overflow-y-auto"
      >
        {groups.map(({ name, choices: ofGroup }) => (
          <div key={name} role="group" aria-label={name}>
            <p
              aria-hidden="true"
              className="text-faint px-2 pt-2.5 pb-0.5 text-xs"
            >
              {name}
            </p>
            {ofGroup.map((choice) => {
              const index = choices.indexOf(choice);
              return (
                <ChoiceOption
                  key={choice.key}
                  id={optionId(index)}
                  choice={choice}
                  isActive={index === active}
                  onClick={() => onChoose(choice)}
                  onPointerMove={({ pointerType }) => {
                    if (pointerType === "mouse") onPoint(choice);
                  }}
                  aria-describedby={
                    index === active ? `${id}-about` : undefined
                  }
                  className="scroll-mb-20"
                />
              );
            })}
          </div>
        ))}
        {isEmpty && (
          <p role="status" className="text-muted px-1 py-3 text-sm">
            Nichts gefunden
          </p>
        )}
      </div>
      <div
        id={`${id}-about`}
        className="min-[50rem]:border-line max-[50rem]:bg-raise max-[50rem]:rounded-box flex flex-col gap-1.5 text-[0.8125rem] leading-[1.45] max-[50rem]:order-first max-[50rem]:min-h-15 max-[50rem]:px-3 max-[50rem]:py-2.5 min-[50rem]:h-37 min-[50rem]:shrink-0 min-[50rem]:overflow-y-auto min-[50rem]:border-t min-[50rem]:pt-3"
      >
        {explanation}
      </div>
    </>
  );
}
