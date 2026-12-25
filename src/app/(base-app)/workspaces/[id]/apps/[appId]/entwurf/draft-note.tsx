"use client";

import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useRef } from "react";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { useHeightVar } from "@/app/_ui/use-height-var";
import { baseAppEditorPath } from "@/lib/auth/routes";

/** Stays in sight below the page as long as the draft is shown. */
export function DraftNote({
  workspaceId,
  appId,
}: {
  workspaceId: string;
  appId: string;
}) {
  const pageId = useSelectedLayoutSegment();
  const bar = useRef<HTMLElement>(null);
  useHeightVar(bar, "--pinned-bar");
  return (
    <aside
      ref={bar}
      data-pinned
      aria-label="Entwurf"
      className="border-control bg-notice-soft text-fg sticky bottom-0 z-10 border-t"
    >
      <div className="mx-auto flex w-full max-w-[75.25rem] flex-wrap items-center gap-x-4 gap-y-2 pt-2 pr-[calc(env(safe-area-inset-right)+1rem)] pb-[calc(env(safe-area-inset-bottom)+0.5rem)] pl-[calc(env(safe-area-inset-left)+1rem)] text-sm">
        <Icon name="eye" className="size-4 shrink-0 max-md:hidden" />
        <p className="min-w-0 flex-1 basis-48 font-semibold wrap-anywhere">
          Entwurf, nur für Verwalter sichtbar
        </p>
        <Link
          href={baseAppEditorPath(workspaceId, appId, pageId ?? undefined)}
          prefetch={false}
          className={`${buttonClass()} shrink-0`}
        >
          Zurück zum Editor
        </Link>
      </div>
    </aside>
  );
}
