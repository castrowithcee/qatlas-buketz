"use client";

import { HistoryLink } from "@/app/_ui/history/history-link";
import { ItemActions } from "@/app/_ui/item-view";
import { useIsDeleted } from "@/app/_ui/item-deleted";

/** To the history of the task, in its head. */
export function TaskHistoryLink({ href }: { href: string }) {
  if (useIsDeleted()) return null;
  return (
    <ItemActions isFirst>
      <HistoryLink href={href} />
    </ItemActions>
  );
}
