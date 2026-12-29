"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { COPY, copyLink } from "@/app/_ui/copy-link";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { LockMark } from "@/app/_ui/lock";
import { Menu } from "@/app/_ui/menu";
import { OutlineButtonRoom } from "@/app/_ui/page-outline-button";
import { PagePath } from "@/app/_ui/page-path";
import { RenameSheet } from "@/app/_ui/page-sheets";
import { noteShownPage } from "@/app/_ui/page-tree-store";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { sharedPagePath, sharedPagesPath } from "@/lib/auth/routes";
import type { SharedPage } from "@/lib/shares";
import { renameSharedPageAction } from "./actions";

/** The way to a shared page as far as it is shared, and the little that can be done. */
export function SharedPageHead({
  workspaceId,
  page,
  info,
}: {
  workspaceId: string;
  page: Pick<
    SharedPage,
    "id" | "title" | "version" | "canEdit" | "protection" | "path"
  >;
  /** What the menu tells about the page. */
  info?: ReactNode;
}) {
  /** The page as it was when renaming began. */
  const [renaming, setRenaming] = useState<typeof page | null>(null);
  const [notice, setNotice] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);
  // Once the share has ended, this tab may say that there was a page.
  useEffect(() => noteShownPage(window.location.pathname), [page.id]);
  const steps = [
    { href: sharedPagesPath(workspaceId), name: "Mit mir geteilt" },
    ...page.path.map(({ id, title }) => ({
      href: sharedPagePath(workspaceId, id),
      name: title,
    })),
  ];
  const above = steps.at(-1)!;
  const lock = page.protection === "none" ? null : page.protection;
  return (
    <div className="@container col-span-full row-start-1">
      <header className="flex min-h-12 items-center gap-1.5 px-1 py-1 md:px-4 @max-[16rem]:flex-wrap">
        <Link
          href={above.href}
          aria-label={`Zurück zu ${above.name}`}
          data-edge-back
          className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <div className="min-w-16 flex-1 max-md:ml-1.5">
          <PagePath steps={steps} current={page.title} />
        </div>
        {lock && (
          <div className="shrink-0">
            <LockMark lock={lock} />
          </div>
        )}
        <Menu
          label={`Aktionen für ${page.title}`}
          look="quiet"
          icon="actions"
          className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
          items={[
            ...(page.canEdit && lock !== "locked"
              ? [{ id: "rename", label: "Umbenennen", icon: "edit" as const }]
              : []),
            COPY,
            { id: "info", label: info, info: true, separated: true },
          ]}
          onSelect={async (id) => {
            setNotice(null);
            if (id === "rename") return setRenaming(page);
            setNotice(await copyLink(sharedPagePath(workspaceId, page.id)));
          }}
        />
        <OutlineButtonRoom />
      </header>
      {notice && (
        <div className="px-4 pb-2 wrap-anywhere">
          <Notice tone={notice.tone}>{notice.text}</Notice>
        </div>
      )}
      {renaming && (
        <RenameSheet
          page={renaming}
          send={(_intent, { id, version }, { title }) =>
            renameSharedPageAction({ pageId: id, version, title }).catch(
              () => ({ status: "refused", message: NO_ANSWER }) as const,
            )
          }
          onDone={({ message }) => {
            setRenaming(null);
            setNotice({ tone: "info", text: message });
          }}
          onClose={() => setRenaming(null)}
        />
      )}
    </div>
  );
}
