"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import type { ComponentProps } from "react";
import { AppBar } from "@/app/_ui/apps/app-bar";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { SeenAsMenu } from "./seen-as";

/** The head of the app at its own address, which names the page that is shown. */
export function AppHead({
  seenAs,
  editPath,
  ...props
}: Omit<ComponentProps<typeof AppBar>, "current" | "children"> & {
  /** For whoever may choose with whose eyes to see it. */
  seenAs?: Omit<ComponentProps<typeof SeenAsMenu>, "pageId">;
  editPath?: string;
}) {
  const pageId = useSelectedLayoutSegment();
  return (
    <AppBar {...props} current={pageId ?? props.pages[0]?.id}>
      {seenAs && <SeenAsMenu {...seenAs} pageId={pageId} />}
      {/* The editor needs more room than a phone has. */}
      {editPath && (
        <Link
          href={pageId ? `${editPath}/${pageId}` : editPath}
          prefetch={false}
          className={`${buttonClass()} max-[699px]:hidden`}
        >
          <Icon name="edit" />
          Bearbeiten
        </Link>
      )}
    </AppBar>
  );
}
