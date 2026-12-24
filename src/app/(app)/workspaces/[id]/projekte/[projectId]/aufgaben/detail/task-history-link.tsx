"use client";

import { HistoryLink } from "@/app/_ui/history/history-link";
import { SheetActions } from "@/app/_ui/sheet";
import { useIsDeleted } from "./task-stand";

/** To the history of the task, in the head of the sheet. */
export function TaskHistoryLink({ href }: { href: string }) {
  if (useIsDeleted()) return null;
  return (
    <SheetActions>
      <HistoryLink href={href} />
    </SheetActions>
  );
}
