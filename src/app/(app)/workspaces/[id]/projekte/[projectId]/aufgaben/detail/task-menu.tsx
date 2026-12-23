"use client";

import { useState } from "react";
import { Menu } from "@/app/_ui/menu";
import { SheetActions } from "@/app/_ui/sheet";
import { TASK_ACTIONS, type ActionTask, type TaskAction } from "./task-actions";
import { useIsDeleted } from "./task-stand";

/** The menu "Aktionen", in the head of the sheet; without an entry for this account there is none. */
export function TaskMenu({
  actions = TASK_ACTIONS,
  ...task
}: ActionTask & { actions?: readonly TaskAction[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const deleted = useIsDeleted();
  const offered = actions.filter((action) => action.allowed(task));
  if (offered.length === 0) return null;
  const Run = offered.find(({ id }) => id === chosen)?.Run;
  return (
    <>
      {!deleted && (
        <SheetActions>
          <Menu
            label="Aktionen"
            look="quiet"
            items={offered}
            onSelect={setChosen}
          />
        </SheetActions>
      )}
      {Run && <Run {...task} onClose={() => setChosen(null)} />}
    </>
  );
}
