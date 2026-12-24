"use client";

import type { ReactNode } from "react";
import type { Change } from "@/app/_ui/follow-changes";
import { LivePlace } from "@/app/_ui/live-place";

const concerns = (change: Change) => change.baseId !== undefined;

/** Keeps the list of bases up to date. */
export function LiveBases({
  accountId,
  workspaceId,
  children,
}: {
  accountId: string;
  workspaceId: string;
  children: ReactNode;
}) {
  return (
    <LivePlace
      accountId={accountId}
      workspaceId={workspaceId}
      concerns={concerns}
    >
      {children}
    </LivePlace>
  );
}
