"use client";

import { ViewBar, type ViewBarProps } from "@/app/_ui/view-bar";
import type { DisplayOptions } from "@/app/_ui/display-options";
import {
  fixedProjectViews,
  projectDisplay,
  projectViewQuery,
  type ProjectSource,
} from "./view-options";

const WORDS = {
  share: "Für den Workspace teilen",
  shared: "geteilt im Workspace",
  kept: "Die Projekte bleiben erhalten.",
  columnHint:
    "Der Name steht immer vorn. Auf dem Handy stehen darunter Fortschritt und Zieltermin und daneben der Status, wenn er gewählt ist.",
};

/** The bar above the projects. */
export function ProjectViews({
  source,
  ...bar
}: ViewBarProps<DisplayOptions> & { source: ProjectSource }) {
  return (
    <ViewBar
      {...bar}
      choices={projectDisplay(source)}
      query={projectViewQuery}
      fixed={fixedProjectViews(bar.path)}
      words={WORDS}
    />
  );
}
