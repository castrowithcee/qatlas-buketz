"use client";

import Link from "next/link";
import type { FileEntry } from "@/lib/files/entries";
import {
  FILE_NAME_MAX_LENGTH,
  FOLDER_COUNTED_ENTRIES,
} from "@/lib/files/rules";
import { Actor } from "../actor";
import { buttonClass } from "../button";
import { DataTable, type Column } from "../data-table";
import { Icon } from "../icons";
import { Rename } from "../rename";
import { Named } from "../symbol";
import { ScanChip } from "../uploads/scan-note";
import { addedDay, adderOf } from "./adder";
import { useFileCommands } from "./commands";
import { iconOf } from "./content-type";
import { FileMenu } from "./menus";
import { fileSize } from "./size";
import { placeOf, type Subject } from "./subject";

const NUMBER = new Intl.NumberFormat("de-DE");
function amountOf({ kind, entries, size }: FileEntry): string {
  if (kind === "file") return fileSize(size!);
  const count = entries!;
  if (count >= FOLDER_COUNTED_ENTRIES) {
    return `${NUMBER.format(FOLDER_COUNTED_ENTRIES)} oder mehr Einträge`;
  }
  return `${count} ${count === 1 ? "Eintrag" : "Einträge"}`;
}

/** The field that renames in place of the name, or the name as it is. */
export function FileName({
  subject,
  children,
}: {
  subject: Subject;
  children: React.ReactNode;
}) {
  const { renaming, saveName, stopRenaming } = useFileCommands();
  if (renaming?.id !== subject.id) return children;
  return (
    <Rename
      name={renaming.name}
      label={subject.kind === "file" ? "Name der Datei" : "Name des Ordners"}
      maxLength={FILE_NAME_MAX_LENGTH}
      save={(name) => saveName(subject, name)}
      onClose={stopRenaming}
    />
  );
}

/** The folders and files of one level. */
export function FileTable({
  entries,
  more,
  next,
  start,
}: {
  entries: FileEntry[];
  /** The address with one more part, null at the end. */
  more: string | null;
  /** The address of the list that follows, once this one holds all it can. */
  next: string | null;
  /** The address of the first one, where this one begins further on. */
  start: string | null;
}) {
  const { shown, home, hrefOf, canEdit } = useFileCommands();
  const withPlace = shown === null && home === null;
  const columns: Column<FileEntry>[] = [
    ...(withPlace
      ? [
          {
            key: "place",
            title: "Ort",
            render: (entry: FileEntry) => <Named {...placeOf(entry)} />,
          },
        ]
      : []),
    {
      key: "size",
      title: "Größe",
      render: (entry) => (
        <span className="whitespace-nowrap tabular-nums">
          {amountOf(entry)}
        </span>
      ),
    },
    ...(entries.some((entry) => adderOf(entry))
      ? [
          {
            key: "by",
            title: "Von",
            render: (entry: FileEntry) => {
              const actor = adderOf(entry);
              return actor && <Actor actor={actor} />;
            },
          },
        ]
      : []),
    {
      key: "on",
      title: "Hinzugefügt",
      render: (entry) => (
        <time
          dateTime={entry.addedAt ?? entry.addedOn}
          className="whitespace-nowrap tabular-nums"
        >
          {addedDay(entry)}
        </time>
      ),
    },
  ];
  return (
    <div className="flex min-w-0 flex-col items-start gap-3">
      {start && (
        <Link href={start} className={buttonClass()}>
          Zum Anfang der Liste
        </Link>
      )}
      <div className="w-full min-w-0">
        <DataTable
          label="Dateien und Ordner"
          rows={entries}
          name={({ name }) => name}
          renderName={(entry, usual) => (
            <FileName subject={entry}>
              {/* A long name without spaces would push the columns out of sight. */}
              <span className="flex min-w-0 flex-wrap items-center gap-x-2 md:min-w-48 [&_span]:wrap-anywhere">
                {usual}
                {entry.kind === "file" && (
                  <ScanChip
                    status={entry.scanStatus!}
                    finding={entry.finding}
                  />
                )}
              </span>
            </FileName>
          )}
          href={hrefOf}
          icon={(entry) => (
            <Icon name={iconOf(entry)} className="text-muted size-4" />
          )}
          subline={(entry) =>
            [
              ...(withPlace ? [entry.placeName] : []),
              amountOf(entry),
              addedDay(entry),
            ].join(", ")
          }
          columns={columns}
          menu={(entry) => (
            <span data-drag-menu className="contents">
              <FileMenu subject={entry} />
            </span>
          )}
          rowData={(entry) =>
            // A page can show a file that the account only sees.
            canEdit(entry) || entry.kind === "file"
              ? {
                  "data-drag-item": entry.id,
                  "data-drag-card": "",
                  ...(entry.kind === "folder" && {
                    "data-drag-list": entry.id,
                    "data-drag-whole": "",
                  }),
                }
              : {}
          }
        />
      </div>
      {(more ?? next) && (
        <Link
          href={(more ?? next)!}
          // More of the same list is no step to go back to.
          replace={more !== null}
          scroll={more === null}
          className={buttonClass()}
        >
          {more ? "Weitere laden" : "Nächste Einträge zeigen"}
        </Link>
      )}
    </div>
  );
}
