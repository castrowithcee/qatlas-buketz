"use client";

import { useState } from "react";
import { Notice } from "@/app/_ui/form";
import { ItemActions } from "@/app/_ui/item-view";
import { Menu } from "@/app/_ui/menu";
import { useWatch, withWatch } from "@/app/_ui/watch";
import { TASK_ACTIONS, type ActionTask, type TaskAction } from "./task-actions";
import { useIsDeleted } from "@/app/_ui/item-deleted";

/**
 * The menu "Aktionen", in the head of the task. Watching is there for everybody who sees the task.
 */
export function TaskMenu({
  actions = TASK_ACTIONS,
  ...task
}: ActionTask & { actions?: readonly TaskAction[] }) {
  const [chosen, setChosen] = useState<string | null>(null);
  const deleted = useIsDeleted();
  const [said, setSaid] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  const watch = useWatch({ kind: "task", id: task.taskId }, (tone, text) =>
    setSaid({ tone, text }),
  );
  const offered = actions.filter((action) => action.allowed(task));
  const Run = offered.find(({ id }) => id === chosen)?.Run;
  return (
    <>
      {!deleted && (
        <ItemActions>
          <Menu
            label="Aktionen"
            look="quiet"
            items={withWatch(offered, watch.items)}
            onSelect={(id) => void (watch.select(id) || setChosen(id))}
            onToggle={watch.load}
          />
        </ItemActions>
      )}
      {said && (
        <div className="w-full">
          <Notice tone={said.tone}>{said.text}</Notice>
        </div>
      )}
      {Run && <Run {...task} onClose={() => setChosen(null)} />}
    </>
  );
}
