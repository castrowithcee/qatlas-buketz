"use client";

import { useState } from "react";
import type { PageField } from "@/lib/fields";
import { FIELD_TYPE_LABELS } from "./field-type-labels";
import { Icon } from "./icons";
import { findOptions, type Option } from "./option";
import { OptionPopover } from "./option-popover";

/** So many entries are drawn, and as many more at the end of the list. */
const STEP = 50;
const NEW = "new";

/** Chooses a custom field for a page, those of the project first. */
export function PageFieldPicker({
  fields,
  isProject,
  canCreate,
  anchor,
  onPick,
  onCreate,
  onClose,
}: {
  /** By name. */
  fields: PageField[];
  isProject: boolean;
  canCreate: boolean;
  /** What it stands beside. */
  anchor: () => HTMLElement;
  onPick: (id: string) => void;
  /** Asks for a new one with this name. */
  onCreate: (name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [most, setMost] = useState(STEP);
  const wanted = query.trim();
  const group = (own: boolean): Option[] =>
    fields
      .filter((field) => field.own === own)
      .map(({ id, name, type }) => ({
        id,
        name,
        detail: FIELD_TYPE_LABELS[type],
        group: own ? "Dieses Projekt" : "Workspace",
      }));
  const found = findOptions([...group(true), ...group(false)], query);
  const problem =
    found.length > 0
      ? null
      : fields.length > 0
        ? "Kein passendes Feld."
        : "Hier gibt es kein weiteres Feld zur Wahl.";
  const who = isProject
    ? "Neue Felder legen Verwalter des Projekts oder Admins des Workspace an."
    : "Neue Felder legen Admins des Workspace an.";
  return (
    <OptionPopover
      label="Eigenes Feld"
      options={[
        ...found.slice(0, most),
        ...(canCreate && found.length <= most
          ? [
              {
                id: NEW,
                name: wanted ? `Neues Feld „${wanted}“` : "Neues Feld",
                sign: <Icon name="plus" className="text-muted size-4" />,
              },
            ]
          : []),
      ]}
      lookup={{
        search(text) {
          setQuery(text);
          setMost(STEP);
        },
        isPending: false,
        message: problem
          ? {
              isError: false,
              text: canCreate ? problem : `${problem} ${who}`,
            }
          : null,
        more:
          found.length > most ? () => setMost((now) => now + STEP) : undefined,
      }}
      chosen={[]}
      anchor={() => anchor().getBoundingClientRect()}
      onClose={onClose}
      onPick={(id) => (id === NEW ? onCreate(wanted) : onPick(id))}
    />
  );
}
