"use client";

import { useState } from "react";
import { flushSync } from "react-dom";
import type { FieldValues, PageField } from "@/lib/fields";
import { fieldTexts } from "./field-value";
import { NewPageFieldSheet, type FieldScope } from "./new-page-field-sheet";
import { PageFieldProperty, type FieldPage } from "./page-field";
import { PageFieldPicker } from "./page-field-picker";
import type { PropertyState } from "./page-property";

/** What a search hit in the values leads to. */
export const FIELDS_ID = "customFields";

/** The entry for a further one in the menu of the properties. */
export const CUSTOM_FIELD = {
  id: "field",
  name: "Eigenes Feld",
  icon: "columns",
} as const;

export type FieldsOfPage = {
  /** By name: those the page can get a value of and those it has one of, for readers only the latter. */
  fields: PageField[];
  values: FieldValues;
  /** Whom the values name. */
  people: FieldPage["people"];
  /** For what the account can add a field. */
  scopes: FieldScope[];
};

/** The values of custom fields at a page, and the way to a further one. */
export function PageFields({
  fields,
  values,
  scopes,
  open,
  setOpen,
  stateOf,
  addButton,
  ...page
}: FieldsOfPage &
  FieldPage & {
    /** The id of the open field, or that of `CUSTOM_FIELD` while one is chosen. */
    open: string | null;
    setOpen: (open: string | null) => void;
    stateOf: (id: string) => PropertyState | undefined;
    /** What opened the choice. */
    addButton: () => HTMLElement;
  }) {
  const [made, setMade] = useState<PageField | null>(null);
  /** The name to begin with. */
  const [asked, setAsked] = useState<string | null>(null);
  // It can open before the page brings it.
  const all =
    made && !fields.some(({ id }) => id === made.id)
      ? [...fields, made]
      : fields;
  // At once, because phones open the keyboard only while the tap is handled.
  const openAtOnce = (id: string) => flushSync(() => setOpen(id));

  return (
    <>
      {all.map((field) => (
        <PageFieldProperty
          key={field.id}
          accountId={page.accountId}
          place={page.place}
          pageId={page.pageId}
          version={page.version}
          people={page.people}
          field={field}
          value={fieldTexts(values[field.id] ?? null).sort()}
          state={stateOf(field.id)}
        />
      ))}
      {open === CUSTOM_FIELD.id && (
        <PageFieldPicker
          fields={all.filter(
            ({ id, selectable }) => selectable && values[id] === undefined,
          )}
          isProject={page.place.kind === "project"}
          canCreate={scopes.length > 0}
          anchor={addButton}
          onClose={() => {
            setOpen(null);
            const active = document.activeElement;
            if (!active || active === document.body || isInList(active)) {
              addButton().focus();
            }
          }}
          onPick={openAtOnce}
          onCreate={setAsked}
        />
      )}
      {asked !== null && (
        <NewPageFieldSheet
          name={asked}
          scopes={scopes}
          place={page.place}
          pageId={page.pageId}
          onClose={() => setAsked(null)}
          onCreated={(field) => {
            // It gives the focus back before the input takes it.
            flushSync(() => setAsked(null));
            setMade(field);
            openAtOnce(field.id);
          }}
        />
      )}
    </>
  );
}

const isInList = (element: Element) => element.closest("[popover]") !== null;
