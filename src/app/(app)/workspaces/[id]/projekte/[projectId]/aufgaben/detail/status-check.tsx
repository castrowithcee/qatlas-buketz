"use client";

import { useState } from "react";
import type { CatalogEntry } from "@/lib/catalogs";
import { CheckButton } from "@/app/_ui/choice";
import { useFillSheet } from "../fill-sheet";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import { useTaskValue } from "./use-task-value";

/** The checkbox above a task. It shares the state with the status below, so both agree. */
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
    "id" | "active" | "category" | "isDefaultDone"
  >[];
}) {
  const fill = useFillSheet();
  const status = useTaskValue(task, control, false, fill.open);
  const [used, setUsed] = useState(false);
  const done =
    statuses.find(({ id }) => id === status.value.status?.[0])?.category ===
    "done";
  const next = statuses.find((entry) =>
    done ? entry.active && entry.category === "open" : entry.isDefaultDone,
  );
  if (!next) return null;
  return (
    <>
      <form {...status.form} className="contents">
        {status.hidden}
        <input type="hidden" name="status" value={next.id} />
        <CheckButton
          checked={done}
          aria-label={`Erledigt: ${title}`}
          onClick={(event) => {
            event.preventDefault();
            setUsed(true);
            status.edit({ status: [next.id] });
            status.save();
          }}
        />
        {(used || status.answered) && (
          <div className="order-last basis-full">{status.bar()}</div>
        )}
      </form>
      {fill.sheet}
    </>
  );
}
