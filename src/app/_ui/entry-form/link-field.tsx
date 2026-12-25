import { useState } from "react";
import { Button } from "../button";
import { Sheet } from "../sheet";
import { TargetSearch } from "../target-search";
import type { Choices } from "./answers";

export type LinkChoice = { id: string; name: string };

/** The entries that one field of type link is set to, chosen by searching for them by name. */
export function LinkField({
  label,
  name,
  multiple,
  chosen,
  errorId,
  find,
  onChange,
}: {
  /** With what says that it is required. */
  label: string;
  name: string;
  multiple: boolean;
  chosen: LinkChoice[];
  errorId?: string;
  /** Null while nothing can be looked for. */
  find: ((q: string) => Promise<Choices | null>) | null;
  onChange: (chosen: LinkChoice[]) => void;
}) {
  const [isOpen, setOpen] = useState(false);
  const [hasMore, setMore] = useState(false);
  return (
    <fieldset
      className="flex min-w-0 flex-col items-start gap-1.5 text-sm"
      aria-invalid={errorId ? true : undefined}
      aria-describedby={errorId}
    >
      <legend className="mb-1 max-w-full wrap-anywhere">{label}</legend>
      {chosen.length > 0 && (
        <ul
          aria-label={`${name}: gewählt`}
          className="flex w-full min-w-0 flex-col gap-1"
        >
          {chosen.map((one) => (
            <li
              key={one.id}
              className="border-line rounded-control flex min-w-0 items-center justify-between gap-2 border pl-2"
            >
              <span className="min-w-0 wrap-anywhere">{one.name}</span>
              <Button
                look="quiet"
                icon="close"
                label={`${one.name} entfernen`}
                onClick={() =>
                  onChange(chosen.filter(({ id }) => id !== one.id))
                }
              />
            </li>
          ))}
        </ul>
      )}
      {(multiple || chosen.length === 0) && (
        <Button icon="search" onClick={() => find && setOpen(true)}>
          {`${name} auswählen`}
        </Button>
      )}
      {isOpen && find && (
        <Sheet title={name} onClose={() => setOpen(false)} footer={null}>
          <TargetSearch
            one="Eintrag"
            many="Einträge"
            none={{
              found: "Nichts gefunden.",
              yet: "Noch keine Einträge zum Wählen.",
            }}
            maxLength={200}
            find={async (text) => {
              const found = await find(text);
              if (!found) return null;
              setMore(found.more);
              return found.data
                .filter(({ id }) => !chosen.some((one) => one.id === id))
                .map(({ id, name }) => ({ id, title: name ?? "Ohne Namen" }));
            }}
            onChoose={({ id, title }) => {
              const next = { id, name: title };
              onChange(multiple ? [...chosen, next] : [next]);
              setOpen(false);
            }}
          >
            {() =>
              hasMore && (
                <p className="text-muted text-xs">
                  Es gibt weitere. Gib einen Teil des Namens ein.
                </p>
              )
            }
          </TargetSearch>
        </Sheet>
      )}
    </fieldset>
  );
}
