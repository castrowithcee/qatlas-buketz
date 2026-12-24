"use client";

import { useState } from "react";
import { ViewBar, type ViewBarProps } from "@/app/_ui/view-bar";
import type { DisplayOptions } from "@/app/_ui/display-options";
import type { BasePerson } from "@/lib/bases";
import {
  ColumnFields,
  type ColumnTask,
  type ManagedFields,
} from "./column-fields";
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
  managed,
  children,
  ...bar
}: ViewBarProps<DisplayOptions> & {
  fields: EntryField[];
  people: BasePerson[];
  /** Null for who may not change the fields. */
  managed: ManagedFields | null;
}) {
  const [task, setTask] = useState<ColumnTask | null>(null);
  return (
    <ViewBar
      {...bar}
      choices={entryDisplay(fields, people)}
      query={entriesQuery}
      fixed={fixedViews(bar.path)}
      words={WORDS}
      columnActions={
        managed
          ? {
              insert: (column, side) =>
                setTask({ kind: "insert", column, side }),
              edit: (column, part) => setTask({ kind: "edit", column, part }),
              remove: (column) => setTask({ kind: "delete", column }),
            }
          : undefined
      }
    >
      {children}
      {managed && task && (
        <ColumnFields managed={managed} task={task} onTask={setTask} />
      )}
    </ViewBar>
  );
}
