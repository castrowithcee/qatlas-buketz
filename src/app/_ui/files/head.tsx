"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { fileFolderPath } from "@/lib/auth/routes";
import { Icon } from "../icons";
import { dropZone } from "../drag";
import { PagePath, type PathStep } from "../page-path";
import { useFileCommands } from "./commands";
import { FileMenu } from "./menus";
import type { Subject } from "./subject";
import { FileName } from "./table";

/** The way to a folder or file, its name and what can be done with it. */
export function FileHead({
  subject,
  folders,
  action,
}: {
  subject: Subject;
  /** The folders it lies in, the outermost first. */
  folders: { id: string; name: string }[];
  action?: ReactNode;
}) {
  const { workspaceId, shown, canEdit } = useFileCommands();
  const isTarget = canEdit(subject);
  const steps: PathStep[] = [
    {
      href: fileFolderPath(workspaceId, shown, null),
      name: "Dateien",
      // The top of the whole workspace is no place to put something.
      ...(shown &&
        isTarget && { zone: { kind: "folder", id: "", name: shown.name } }),
    },
    ...folders.map(({ id, name }) => ({
      href: fileFolderPath(workspaceId, shown, id),
      name,
      ...(isTarget && { zone: { kind: "folder", id, name } }),
    })),
  ];
  const above = steps.at(-1)!;
  return (
    <div className="border-rule @container border-b">
      <header className="flex min-h-12 items-center gap-1.5 px-1 py-1 md:px-6 @max-[16rem]:flex-wrap">
        <Link
          href={above.href}
          aria-label={`Zurück zu ${above.name}`}
          data-edge-back
          {...(above.zone && dropZone(above.zone))}
          className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </Link>
        <PagePath steps={steps} above="Übergeordnete Ordner" />
        <FileName subject={subject}>
          <h1 className="min-w-16 font-[650] wrap-anywhere">{subject.name}</h1>
        </FileName>
        <FileMenu subject={subject} isOpen />
        {action && <div className="ml-auto shrink-0">{action}</div>}
      </header>
    </div>
  );
}
