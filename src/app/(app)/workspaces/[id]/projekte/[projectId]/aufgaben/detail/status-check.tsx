"use client";

import type { CatalogEntry } from "@/lib/catalogs";
import { CheckButton } from "@/app/_ui/choice";
import { useFillSheet } from "../fill-sheet";
import { checkedStatusOf } from "../task-lists";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useTaskValue } from "./use-task-value";

/**
 * The checkbox above a task. It shares the state with the status below, which shows how saving goes;
 * only the answer to this very form stands here.
 */
export function StatusCheck({
  task,
  control,
  title,
  statuses,
}: {
  task: EditedTask;
  control: Control;
  title: string;
  statuses: Pick<
    CatalogEntry,
    "id" | "active" | "category" | "isDefaultDone" | "color" | "listId"
  >[];
}) {
  const fill = useFillSheet();
  const status = useTaskValue(task, control, false, fill.open);
  const current = statuses.find(({ id }) => id === status.value.status?.[0]);
  const done = current?.category === "done";
  const next =
    current?.category &&
    checkedStatusOf(statuses, {
      status: current.id,
      statusCategory: current.category,
    });
  if (!next) return null;
  return (
    <>
      <form {...status.form} className="contents">
        {status.hidden}
        <input type="hidden" name="status" value={next.id} />
        <CheckButton
          checked={done}
          color={current?.color}
          aria-label={`Erledigt: ${title}`}
          onClick={(event) => {
            event.preventDefault();
            status.edit({ status: [next.id] });
            status.save();
          }}
        />
        {status.answered && (
          <div className="order-last basis-full">{status.bar()}</div>
        )}
      </form>
      {fill.sheet}
    </>
  );
}
