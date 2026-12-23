"use client";

import { ViewBar, type ViewBarProps } from "@/app/_ui/view-bar";
import {
  displayChoices,
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

const WORDS = {
  share: "Für das Projekt teilen",
  shared: "geteilt im Projekt",
  kept: "Die Aufgaben bleiben erhalten.",
  columnHint:
    "Der Titel steht immer vorn. Auf dem Handy erscheinen nur die ersten gewählten Felder.",
};

/** The bar above the tasks of a page. */
export function SavedViews({
  source,
  allTasks = true,
  ...bar
}: ViewBarProps<ViewOptions> & {
  source: ViewSource;
  /** Whether "Alle Aufgaben" stands first. Without it one of the items is always open. */
  allTasks?: boolean;
}) {
  return (
    <ViewBar
      {...bar}
      choices={displayChoices(source)}
      query={viewQuery}
      fixed={
        allTasks
          ? [{ name: "Alle Aufgaben", href: bar.path, presentation: "list" }]
          : []
      }
      words={WORDS}
    />
  );
}
