"use client";

import { createContext, useContext } from "react";
import type { DisplayChoices, DisplayOptions } from "./display-options";

/** By the column of a custom field, the page that edits it; only what the account may open. */
export type FieldLinks = Record<string, string>;

/** What can be done with the fields behind the columns of a table, for who may change them. */
export type ColumnActions = {
  /** Adds one beside a column. */
  insert: (column: string, side: "left" | "right") => void;
  edit: (column: string, part?: "description") => void;
  remove: (column: string) => void;
};

export type Display = {
  choices: DisplayChoices;
  /** With what was chosen last, also while the page still loads it. */
  options: DisplayOptions;
  /** Takes effect at once. */
  onChange: (next: DisplayOptions) => void;
  fieldLinks?: FieldLinks;
  /** In place of `fieldLinks`, where the page has the forms itself. */
  columnActions?: ColumnActions;
};

/** What the ViewBar above a table offers, for the headings of its columns. */
export const DisplayContext = createContext<Display | null>(null);

/** Null for a table without display options. */
export const useDisplay = () => useContext(DisplayContext);
