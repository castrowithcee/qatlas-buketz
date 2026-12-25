"use client";

import { useCallback, type ReactNode } from "react";
import { shownIn, type Change } from "@/app/_ui/follow-changes";
import { LivePlace } from "@/app/_ui/live-place";

/**
 * Keeps the pages of a base up to date. Not for its entries, their comments and files: whatever shows some of
 * them follows them itself, because it loads only those in sight. Nor for its views on pages, which it does
 * not show.
 */
export function LiveBase({
  accountId,
  workspaceId,
  baseId,
  children,
}: {
  accountId: string;
  workspaceId: string;
  baseId: string;
  children: ReactNode;
}) {
  const concerns = useCallback(
    (change: Change) =>
      change.type !== "base_entry" &&
      change.type !== "base_comment" &&
      change.type !== "base_entry_files" &&
      change.type !== "base_page_view" &&
      shownIn(baseId)(change),
    [baseId],
  );
  return (
    <LivePlace
      accountId={accountId}
      workspaceId={workspaceId}
      place={{ kind: "base", id: baseId }}
      concerns={concerns}
    >
      {children}
    </LivePlace>
  );
}
