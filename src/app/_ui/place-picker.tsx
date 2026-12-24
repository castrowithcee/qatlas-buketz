"use client";

import { useState } from "react";
import { Select } from "./choice";
import { Menu } from "./menu";
import { placeLabel } from "./place-names";
import { Sign } from "./symbol";
import { useScript } from "./use-script";

const GROUPS = {
  project: "Projekte",
  teamspace: "Teamspaces",
  base: "Bases",
  personal: "Persönliche Bereiche",
} as const;

const KINDS = Object.keys(GROUPS) as (keyof typeof GROUPS)[];

export type PickedPlace = {
  id: string;
  kind: keyof typeof GROUPS;
  name: string;
};

/**
 * Chooses one place, with the symbols of all of them, which an option of a select cannot show. It
 * sends its value like one, but whoever uses it has to say when nothing was chosen.
 */
export function PlacePicker({
  label,
  name,
  places,
  empty,
  value,
  defaultValue = "",
  autoFocus = false,
  onChange,
}: {
  label: string;
  name: string;
  places: PickedPlace[];
  /** What stands there as long as nothing is chosen. */
  empty: string;
  /** With it the choice is up to the caller. */
  value?: string;
  defaultValue?: string;
  /** Takes the focus when the sheet around it opens. */
  autoFocus?: boolean;
  onChange?: (id: string) => void;
}) {
  const [own, setOwn] = useState(defaultValue);
  const script = useScript();
  const chosen = value ?? own;
  const choose = (id: string) => {
    setOwn(id);
    onChange?.(id);
  };
  if (!script) {
    return (
      <Select
        label={label}
        name={name}
        required
        empty={empty}
        options={places.map(({ id, kind, name }) => ({
          id,
          name: placeLabel(kind, name),
        }))}
        defaultValue={chosen}
      />
    );
  }
  const place = places.find(({ id }) => id === chosen);
  const isMixed = places.some(({ kind }) => kind !== places[0]!.kind);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-sm">
      <input type="hidden" name={name} value={place?.id ?? ""} />
      <span aria-hidden="true" className="break-words">
        {label}
      </span>
      <Menu
        label={label}
        look="secondary"
        value={chosen}
        className="w-full justify-start! font-normal! [&>svg:last-child]:ml-auto"
        items={KINDS.flatMap((wanted) =>
          places
            .filter(({ kind }) => kind === wanted)
            .map(({ id, kind, name }) => ({
              id,
              label: placeLabel(kind, name),
              sign: <Sign kind={kind} id={id} />,
              ...(isMixed && { group: GROUPS[kind] }),
            })),
        )}
        onSelect={choose}
        searchable
        autoFocus={autoFocus}
      >
        <span className="sr-only">{label}: </span>
        {place && <Sign kind={place.kind} id={place.id} />}
        <span className="min-w-0 truncate">
          {place ? placeLabel(place.kind, place.name) : empty}
        </span>
      </Menu>
    </div>
  );
}
