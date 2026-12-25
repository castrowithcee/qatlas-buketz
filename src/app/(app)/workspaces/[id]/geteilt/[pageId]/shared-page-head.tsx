"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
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

/** The way to a shared page as far as it is shared, its title and the little that can be done. */
export function SharedPageHead({
  workspaceId,
  page,
}: {
  workspaceId: string;
  page: Pick<
    SharedPage,
    "id" | "title" | "version" | "canEdit" | "protection" | "path"
  >;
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
    <div className="border-rule @container col-span-full row-start-1 border-b">
      <header className="flex min-h-12 items-center gap-1.5 px-1 py-1 md:px-4 @max-[16rem]:flex-wrap">
        <Link
          href={above.href}
          aria-label={`Zurück zu ${above.name}`}
          data-edge-back
          className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <PagePath steps={steps} />
        <h1 className="min-w-16 font-[650] wrap-anywhere">{page.title}</h1>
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
          ]}
          onSelect={async (id) => {
            setNotice(null);
            if (id === "rename") return setRenaming(page);
            setNotice(await copyLink(sharedPagePath(workspaceId, page.id)));
          }}
        />
        {lock && (
          <div className="ml-auto shrink-0">
            <LockMark lock={lock} />
          </div>
        )}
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
