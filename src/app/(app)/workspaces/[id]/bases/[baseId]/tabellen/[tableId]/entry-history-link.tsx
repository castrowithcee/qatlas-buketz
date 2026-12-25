"use client";

import { createContext, useContext, type ReactNode } from "react";
import { HistoryLink } from "@/app/_ui/history/history-link";
import { ItemActions } from "@/app/_ui/item-view";
import { baseEntryHistoryPath } from "@/lib/auth/routes";
import { useSource } from "./source";

const MayRead = createContext(false);

/** Says whether the account may see the history, for the open entry below. */
export function EntryHistoryRight({
  may,
  children,
}: {
  may: boolean;
  children: ReactNode;
}) {
  return <MayRead value={may}>{children}</MayRead>;
}

/** To the history of the open entry, in its head. */
export function EntryHistoryLink({ entryId }: { entryId: string }) {
  const { workspaceId, baseId, tableId } = useSource().place;
  if (!useContext(MayRead)) return null;
  return (
    <ItemActions isFirst>
      <HistoryLink
        href={baseEntryHistoryPath(workspaceId, baseId, tableId, entryId)}
      />
    </ItemActions>
  );
}
