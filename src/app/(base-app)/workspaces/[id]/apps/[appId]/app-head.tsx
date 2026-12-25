"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { ComponentProps } from "react";
import { AppBar } from "@/app/_ui/apps/app-bar";

/** The head of the app at its own address, which names the page that is shown. */
export function AppHead(props: Omit<ComponentProps<typeof AppBar>, "current">) {
  const pageId = useSelectedLayoutSegment();
  return <AppBar {...props} current={pageId ?? props.pages[0]?.id} />;
}
