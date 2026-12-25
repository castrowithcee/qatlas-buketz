"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { ComponentProps } from "react";
import { AppBar } from "@/app/_ui/apps/app-bar";
import { SeenAsMenu } from "./seen-as";

/** The head of the app at its own address, which names the page that is shown. */
export function AppHead({
  seenAs,
  ...props
}: Omit<ComponentProps<typeof AppBar>, "current" | "children"> & {
  /** For whoever may choose with whose eyes to see it. */
  seenAs?: Omit<ComponentProps<typeof SeenAsMenu>, "pageId">;
}) {
  const pageId = useSelectedLayoutSegment();
  return (
    <AppBar {...props} current={pageId ?? props.pages[0]?.id}>
      {seenAs && <SeenAsMenu {...seenAs} pageId={pageId} />}
    </AppBar>
  );
}
