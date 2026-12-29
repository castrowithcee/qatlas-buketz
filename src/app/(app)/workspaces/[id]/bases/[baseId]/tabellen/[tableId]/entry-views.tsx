"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { ViewBar, type ViewBarProps } from "@/app/_ui/view-bar";
import type { DisplayOptions } from "@/app/_ui/display-options";
import { ENTRY_PARAM } from "@/lib/auth/routes";
import type { BasePerson } from "@/lib/bases";
import {
  ColumnFields,
  type ColumnTask,
  type ManagedFields,
} from "./column-fields";
import type { EntryField } from "./types";
import {
  entriesQuery,
  entryDisplay,
  fixedViews,
  WITHOUT_ACCOUNT_PARAM,
} from "./view-options";

const WORDS = {
  share: "Für die Base teilen",
  shared: "geteilt in der Base",
  kept: "Die Einträge bleiben erhalten.",
};

/** The bar above the entries of a table. */
export function EntryViews({
  baseId,
  fields,
  people,
  managed,
  children,
  ...bar
}: ViewBarProps<DisplayOptions> & {
  baseId: string;
  fields: EntryField[];
  /** Those whose names are known. */
  people: BasePerson[];
  /** Null for who may not change the fields. */
  managed: ManagedFields | null;
}) {
  const [task, setTask] = useState<ColumnTask | null>(null);
  const search = useSearchParams();
  const entryId = search.get(ENTRY_PARAM);
  const isOnly = search.get(WITHOUT_ACCOUNT_PARAM) === "1";
  return (
    <ViewBar
      {...bar}
      choices={(options) => entryDisplay(fields, people, baseId, options)}
      query={entriesQuery}
      fixed={fixedViews(bar.path)}
      words={WORDS}
      // One that is open beside the table stays so with another filter.
      carried={entryId ? `${ENTRY_PARAM}=${entryId}` : ""}
      kept={isOnly ? `${WITHOUT_ACCOUNT_PARAM}=1` : ""}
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
