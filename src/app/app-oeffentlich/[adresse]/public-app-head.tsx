"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import type { ComponentProps } from "react";
import { AppBar } from "@/app/_ui/apps/app-bar";
import { SignInLink } from "./sign-in-link";

/** The head of a public app for whoever has no access to it. */
export function PublicAppHead(
  props: Pick<ComponentProps<typeof AppBar>, "name" | "icon" | "color"> & {
    pages: ComponentProps<typeof AppBar>["pages"];
  },
) {
  const pageId = useSelectedLayoutSegment();
  return (
    <AppBar
      {...props}
      leaveTo={null}
      current={pageId ?? props.pages[0]?.id}
      isPlain
    >
      <SignInLink />
    </AppBar>
  );
}
