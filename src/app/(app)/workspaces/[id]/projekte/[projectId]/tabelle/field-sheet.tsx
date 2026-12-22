"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/app/_ui/button";
import { Check } from "@/app/_ui/choice";
import { Sheet } from "@/app/_ui/sheet";
import {
  chosenColumns,
  columnChoices,
  defaultColumns,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";

/** "Felder": which columns the table shows and in which order, written into the address. */
export function FieldsButton({
  path,
  source,
  options,
  columns,
}: {
  /** Address of the view without query. */
  path: string;
  source: ViewSource;
  options: ViewOptions;
  /** The shown columns. */
  columns: string[];
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<string[] | null>(null);
  const [message, setMessage] = useState("");
  const choices = columnChoices(source);
  const chosen = (draft ?? []).flatMap(
    (id) => choices.find((choice) => choice.id === id) ?? [],
  );
  const rows = [...chosen, ...choices.filter(({ id }) => !draft?.includes(id))];

  function move(
    button: HTMLButtonElement,
    id: string,
    name: string,
    by: -1 | 1,
  ) {
    const from = draft!.indexOf(id);
    const to = from + by;
    if (to < 0 || to >= draft!.length) return;
    const next = [...draft!];
    next.splice(from, 1);
    next.splice(to, 0, id);
    // Reordering may move the focused button out of the document for a moment.
    flushSync(() => setDraft(next));
    button.focus();
    setMessage(`${name} steht jetzt an Stelle ${to + 1} von ${next.length}.`);
  }

  return (
    <>
      <Button
        onClick={() => {
          setMessage("");
          setDraft(columns);
        }}
      >
        Felder
      </Button>
      {draft && (
        <Sheet
          title="Felder"
          onClose={() => setDraft(null)}
          footer={
            <>
              <Button
                look="quiet"
                onClick={() => setDraft(defaultColumns(source))}
              >
                Zurücksetzen
              </Button>
              <Button
                look="primary"
                onClick={() => {
                  setDraft(null);
                  const fields = chosenColumns(source, draft);
                  router.push(path + viewQuery({ ...options, fields }), {
                    scroll: false,
                  });
                }}
              >
                Anwenden
              </Button>
            </>
          }
        >
          <p className="text-muted text-sm">
            Der Titel steht immer vorn. Auf dem Handy erscheinen nur die ersten
            gewählten Felder.
          </p>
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
                        aria-disabled={
                          by < 0 ? at === 0 : at === draft.length - 1
                        }
                        className={`aria-disabled:opacity-60 ${by < 0 ? "[&>svg]:rotate-180" : ""}`}
                        onClick={(event) =>
                          move(event.currentTarget, id, name, by)
                        }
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
      )}
    </>
  );
}
