"use client";

import { ViewBar, type ViewBarProps } from "@/app/_ui/view-bar";
import type { DisplayOptions } from "@/app/_ui/display-options";
import type { BasePerson } from "@/lib/bases";
import type { EntryField } from "./types";
import { entriesQuery, entryDisplay, fixedViews } from "./view-options";

const WORDS = {
  share: "Für die Base teilen",
  shared: "geteilt in der Base",
  kept: "Die Einträge bleiben erhalten.",
};

/** The bar above the entries of a table. */
export function EntryViews({
  fields,
  people,
  ...bar
}: ViewBarProps<DisplayOptions> & {
  fields: EntryField[];
  people: BasePerson[];
}) {
  return (
    <ViewBar
      {...bar}
      choices={entryDisplay(fields, people)}
      query={entriesQuery}
      fixed={fixedViews(bar.path)}
      words={WORDS}
    />
  );
}
