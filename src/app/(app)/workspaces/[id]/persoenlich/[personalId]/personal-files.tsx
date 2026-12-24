"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { placeFilesUrl } from "@/app/_ui/uploads/uploads";
import { filePath } from "@/lib/auth/routes";
import type { ScanStatus } from "@/lib/files/shown";

export type ListedFile = { id: string; name: string; scanStatus: ScanStatus };

const NOTES: Partial<Record<ScanStatus, string>> = {
  pending: "wird geprüft",
  unscanned: "ungeprüft",
  blocked: "gesperrt",
};

/** The files of the area by name, further ones on demand. */
export function PersonalFiles({
  workspaceId,
  personalId,
  first,
  next,
}: {
  workspaceId: string;
  personalId: string;
  first: ListedFile[];
  next: string | null;
}) {
  const [more, setMore] = useState<ListedFile[]>([]);
  const [cursor, setCursor] = useState(next);
  const [hasFailed, setFailed] = useState(false);
  const files = [...first, ...more];
  const place = { kind: "personal" as const, id: personalId };

  async function load() {
    setFailed(false);
    const url = placeFilesUrl(place);
    try {
      const response = await fetch(
        `${url}?${new URLSearchParams({ cursor: cursor! })}`,
      );
      if (!response.ok) throw new Error(String(response.status));
      const page = await response.json();
      setMore((before) => [...before, ...page.data]);
      setCursor(page.nextCursor);
    } catch {
      setFailed(true);
    }
  }

  if (files.length === 0) {
    return <p className="text-muted text-sm">Noch keine Dateien.</p>;
  }
  return (
    <>
      <ul aria-label="Dateien" className="flex flex-col">
        {files.map(({ id, name, scanStatus }) => {
          const note = NOTES[scanStatus];
          return (
            <li key={id}>
              <Link
                href={filePath(workspaceId, place, id)}
                prefetch={false}
                className="hover:bg-hover rounded-control min-h-target flex items-center gap-2 px-2 py-1 text-sm"
              >
                <Icon name="file" />
                <span className="min-w-0 flex-1 break-all">{name}</span>
                {note && <span className="text-muted">{note}</span>}
              </Link>
            </li>
          );
        })}
      </ul>
      {hasFailed && (
        <Notice tone="error">Die Dateien konnten nicht geladen werden.</Notice>
      )}
      {cursor && (
        <Button look="quiet" className="self-start" onClick={load}>
          Weitere Dateien laden
        </Button>
      )}
    </>
  );
}
