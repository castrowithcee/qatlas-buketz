"use client";

import { createContext, useContext } from "react";
import type { DisplayChoices, DisplayOptions } from "./display-options";

/** By the column of a custom field, the page that edits it; only what the account may open. */
export type FieldLinks = Record<string, string>;

export type Display = {
  choices: DisplayChoices;
  /** With what was chosen last, also while the page still loads it. */
  options: DisplayOptions;
  /** Takes effect at once. */
  onChange: (next: DisplayOptions) => void;
  fieldLinks?: FieldLinks;
};

/** What the ViewBar above a table offers, for the headings of its columns. */
export const DisplayContext = createContext<Display | null>(null);

/** Null for a table without display options. */
export const useDisplay = () => useContext(DisplayContext);
