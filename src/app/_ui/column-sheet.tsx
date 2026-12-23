"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import { Check } from "./choice";
import type { DisplayChoices } from "./display-options";
import { Sheet } from "./sheet";

/** Which columns the table shows and in which order. Each step takes effect at once. */
export function ColumnSheet({
  choices: { columns: choices, defaultColumns },
  hint,
  columns,
  onChange,
  onClose,
}: {
  choices: Pick<DisplayChoices, "columns" | "defaultColumns">;
  /** What stands before the columns, and what of them a phone shows. */
  hint: string;
  /** The shown columns. */
  columns: string[];
  onChange: (columns: string[]) => void;
  onClose: () => void;
}) {
  const [draft, setState] = useState(columns);
  const [message, setMessage] = useState("");
  const setDraft = (next: string[]) => {
    setState(next);
    onChange(next);
  };
  const chosen = draft.flatMap(
    (id) => choices.find((choice) => choice.id === id) ?? [],
  );
  const rows = [...chosen, ...choices.filter(({ id }) => !draft.includes(id))];

  function move(
    button: HTMLButtonElement,
    id: string,
    name: string,
    by: -1 | 1,
  ) {
    const from = draft.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= draft.length) return;
    const next = [...draft];
    next.splice(from, 1);
    next.splice(to, 0, id);
    // Reordering may move the focused button out of the document for a moment.
    flushSync(() => setState(next));
    onChange(next);
    button.focus();
    setMessage(`${name} steht jetzt an Stelle ${to + 1} von ${next.length}.`);
  }

  return (
    <Sheet
      title="Spalten ordnen"
      onClose={onClose}
      footer={
        <>
          <Button look="quiet" onClick={() => setDraft(defaultColumns)}>
            Standardspalten
          </Button>
          <Button look="primary" onClick={onClose}>
            Fertig
          </Button>
        </>
      }
    >
      <p className="text-muted text-sm">{hint}</p>
      <ul className="flex flex-col">
        {rows.map(({ id, name }) => {
          const at = draft.indexOf(id);
          return (
            <li key={id} className="flex items-center gap-1">
              <div className="min-w-0 flex-1">
                <Check
                  checked={at >= 0}
                  onChange={(event) =>
                    setDraft(
                      event.target.checked
                        ? [...draft, id]
                        : draft.filter((one) => one !== id),
                    )
                  }
                >
                  {name}
                </Check>
              </div>
              {at >= 0 &&
                ([-1, 1] as const).map((by) => (
                  <Button
                    key={by}
                    look="quiet"
                    icon="chevron"
                    label={`${name} nach ${by < 0 ? "vorn" : "hinten"}`}
                    // Not disabled: the focus stays on the button at the end of the list.
                    aria-disabled={by < 0 ? at === 0 : at === draft.length - 1}
                    className={`aria-disabled:opacity-60 ${by < 0 ? "[&>svg]:rotate-180" : ""}`}
                    onClick={(event) => move(event.currentTarget, id, name, by)}
                  />
                ))}
            </li>
          );
        })}
      </ul>
      <p role="status" className="sr-only">
        {message}
      </p>
    </Sheet>
  );
}
