"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import type { ReactNode } from "react";
import { boardPath, fileFolderPath } from "@/lib/auth/routes";
import type { ShownSymbol } from "@/lib/symbols/rules";
import { Button } from "./button";
import { Notice } from "./form";
import { Icon } from "./icons";
import { Filtered } from "./list-filter";
import { currentPlace, type NavWorkspace } from "./nav-entries";
import { AddFirst } from "./sidebar-actions";
import { Sign } from "./symbol";
import { useAreaRows } from "./use-area-rows";

type Props = {
  workspace: NavWorkspace;
  pathname: string;
  /** Missing for who may not add one. */
  onAdd: (() => void) | undefined;
};

/** One list that is read on its own, and what stands there instead of it. */
function ReadList<Row extends { id: string; name: string }>({
  read: { rows, failed, reload },
  title,
  label,
  empty,
  first,
  onAdd,
  children,
}: {
  read: ReturnType<typeof useAreaRows<Row>>;
  title: string;
  /** Of the list. */
  label: string;
  empty: string;
  first: string;
  onAdd: Props["onAdd"];
  children: (row: Row) => ReactNode;
}) {
  const t = useTranslations("frame.list");
  if (failed && !rows) {
    return (
      <div className="flex flex-col items-start gap-1 px-2">
        <Notice tone="error">{t("loadFailed")}</Notice>
        <Button look="quiet" onClick={reload}>
          {t("reload")}
        </Button>
      </div>
    );
  }
  if (!rows) {
    return (
      <p role="status" className="text-muted px-2 text-sm">
        {t("loading")}
      </p>
    );
  }
  if (rows.length === 0) {
    return onAdd ? (
      <AddFirst onClick={onAdd}>{first}</AddFirst>
    ) : (
      <p className="text-muted px-2 text-sm">{empty}</p>
    );
  }
  return (
    <Filtered title={title} rows={rows}>
      {(shown) => (
        <ul aria-label={label}>
          {shown.map((row) => (
            <li
              key={row.id}
              className="hover:bg-hover has-[[aria-current]]:bg-active rounded-control flex items-center pl-4"
            >
              {children(row)}
            </li>
          ))}
        </ul>
      )}
    </Filtered>
  );
}

function RowLink({
  href,
  pathname,
  tip,
  sign,
  children,
}: {
  href: string;
  pathname: string;
  tip: string;
  sign: ReactNode;
  children: ReactNode;
}) {
  return (
    <Link
      prefetch={false}
      href={href}
      aria-current={currentPlace(pathname, href)}
      data-tip={tip}
      className="text-muted aria-[current]:text-fg min-h-target flex min-w-0 flex-1 items-center gap-2 py-1 pr-2 text-sm aria-[current]:font-semibold"
    >
      {sign}
      <span className="min-w-0 truncate">{children}</span>
    </Link>
  );
}

/** The boards of all places that the account sees, as the overview has them. */
export function BoardLinks({ workspace, pathname, onAdd }: Props) {
  const t = useTranslations("frame");
  const read = useAreaRows<{
    id: string;
    name: string;
    symbol: ShownSymbol | null;
  }>(workspace.id, "boards?fields=id,name,symbol", "board");
  return (
    <ReadList
      read={read}
      title={t("nav.boards.title")}
      label={t("list.boardsIn", { name: workspace.name })}
      empty={t("list.noBoards")}
      first={t("list.firstBoard")}
      onAdd={onAdd}
    >
      {({ id, name, symbol }) => (
        <RowLink
          href={boardPath(workspace.id, null, id)}
          pathname={pathname}
          tip={name}
          sign={<Sign kind="board" id={id} symbol={symbol} />}
        >
          {name}
        </RowLink>
      )}
    </ReadList>
  );
}

/** The folders at the top of all places that the account sees, as the overview has them. */
export function FolderLinks({ workspace, pathname, onAdd }: Props) {
  const t = useTranslations("frame");
  const read = useAreaRows<{ id: string; name: string; placeName: string }>(
    workspace.id,
    "file-entries?kind=folder&fields=id,name,placeName",
    "file_folder",
  );
  return (
    <ReadList
      read={read}
      title={t("nav.files.title")}
      label={t("list.foldersIn", { name: workspace.name })}
      empty={t("list.noFolders")}
      first={t("list.firstFolder")}
      onAdd={onAdd}
    >
      {({ id, name, placeName }) => (
        <RowLink
          href={fileFolderPath(workspace.id, null, id)}
          pathname={pathname}
          tip={t("list.folderIn", { name, place: placeName })}
          sign={<Icon name="projects" />}
        >
          {name}
        </RowLink>
      )}
    </ReadList>
  );
}
