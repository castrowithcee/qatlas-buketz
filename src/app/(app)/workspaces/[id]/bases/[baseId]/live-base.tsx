"use client";

import { useMemo, type ReactNode } from "react";
import { shownInBase } from "@/app/_ui/follow-changes";
import { LivePlace } from "@/app/_ui/live-place";

/** Keeps the pages of a base up to date, but for its entries. */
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
  const concerns = useMemo(() => shownInBase(baseId), [baseId]);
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
