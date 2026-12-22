"use client";

import { useState } from "react";
import { Menu } from "@/app/_ui/menu";
import { TASK_ACTIONS, type ActionTask, type TaskAction } from "./task-actions";

/** The menu "Aktionen"; without an entry for this account there is none. */
export function TaskMenu({
  actions = TASK_ACTIONS,
  ...task
}: ActionTask & { actions?: readonly TaskAction[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const offered = actions.filter((action) => action.allowed(task));
  if (offered.length === 0) return null;
  const Run = offered.find(({ id }) => id === chosen)?.Run;
  return (
    <>
      <Menu label="Aktionen" items={offered} onSelect={setChosen}>
        Aktionen
      </Menu>
      {Run && <Run {...task} onClose={() => setChosen(null)} />}
    </>
  );
}
