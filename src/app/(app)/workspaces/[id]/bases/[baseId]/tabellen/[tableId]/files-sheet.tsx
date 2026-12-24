"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { fileSize } from "@/app/_ui/files/size";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import { UndoBar } from "@/app/_ui/undo";
import { FilePicker } from "@/app/_ui/uploads/file-picker";
import { ScanChip } from "@/app/_ui/uploads/scan-note";
import { UploadList } from "@/app/_ui/uploads/upload-list";
import {
  removeUpload,
  startUpload,
  useUploads,
} from "@/app/_ui/uploads/uploads";
import { filePath } from "@/lib/auth/routes";
import type { BaseEntryFiles } from "@/lib/bases/entry";
import { Thumbnail } from "./file-value";

const files = (count: number) =>
  `${count.toLocaleString("de-DE")} ${count === 1 ? "Datei" : "Dateien"}`;

/** How many files there are besides those that are shown, and why. */
export const WithheldFiles = ({
  held: { hidden, unavailable },
}: {
  held: Pick<BaseEntryFiles, "hidden" | "unavailable">;
}) => (
  <>
    {hidden > 0 && (
      <p className="text-muted text-sm">Keine Berechtigung: {files(hidden)}</p>
    )}
    {unavailable > 0 && (
      <p className="text-muted text-sm">
        Nicht verfügbar: {files(unavailable)}
      </p>
    )}
  </>
);

/**
 * The window "Dateien" of an entry: its files with those who may change them adding and removing.
 * Where they are held, in a field or elsewhere, is for the caller.
 */
export function FilesSheet({
  subject,
  held,
  workspaceId,
  canEdit,
  uploadUrl,
  uploadScope,
  maxBytes,
  change,
  onUploaded,
  onClose,
}: {
  /** What the files belong to. */
  subject: string;
  held: BaseEntryFiles | undefined;
  workspaceId: string;
  canEdit: boolean;
  /** Takes a file by POST and adds it. */
  uploadUrl: string;
  uploadScope: string;
  maxBytes: number;
  /** Sets the files, as far as they are still those in `seen`. Says why not. */
  change: (ids: string[], seen: string[]) => Promise<string | null>;
  onUploaded: () => void;
  onClose: () => void;
}) {
  const { files: list = [], hidden = 0, unavailable = 0 } = held ?? {};
  const ids = list.map(({ id }) => id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<{
    text: string;
    before: string[];
    after: string[];
    done?: boolean;
  } | null>(null);
  const uploads = useUploads(uploadScope);
  const open = uploads.filter(
    (one) => one.status !== "done" || !ids.includes(one.stored?.id ?? ""),
  );
  // A finished upload stands until the entry lists its file.
  useEffect(() => {
    for (const one of uploads) {
      if (!open.includes(one)) removeUpload(uploadScope, one.key);
    }
  });
  // Its button goes with the file, so the focus moves to the way back.
  const undo = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (removed && !removed.done) undo.current?.focus();
  }, [removed]);

  async function send(next: string[], seen: string[]) {
    setBusy(true);
    setError(null);
    const message = await change(next, seen);
    setError(message);
    setBusy(false);
    return message === null;
  }
  async function remove(id: string, name: string) {
    const after = ids.filter((one) => one !== id);
    if (await send(after, ids)) {
      setRemoved({ text: `„${name}“ entfernt.`, before: ids, after });
    }
  }

  return (
    <Sheet title="Dateien" full wide footer={null} onClose={onClose}>
      <p className="text-muted text-sm wrap-anywhere">{subject}</p>
      {error && <Notice tone="error">{error}</Notice>}
      {list.length > 0 && (
        <ul aria-label="Dateien des Eintrags" className="flex flex-col">
          {list.map((file) => (
            <li key={file.id} className="flex min-w-0 items-center gap-3 py-1">
              <Thumbnail
                file={file}
                fallback={
                  <span className="rounded-control bg-active flex size-8 shrink-0 items-center justify-center">
                    <Icon name="file" />
                  </span>
                }
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <Link
                  href={filePath(workspaceId, null, file.id)}
                  className="min-h-target inline-flex items-center self-start font-medium break-all underline"
                >
                  {file.name}
                </Link>
                <span className="text-muted flex flex-wrap items-center gap-2 text-xs">
                  {fileSize(file.size)}
                  <ScanChip status={file.scanStatus} finding={null} />
                </span>
              </span>
              {canEdit && (
                <Button
                  look="quiet"
                  disabled={busy}
                  aria-label={`Entfernen: „${file.name}“`}
                  onClick={() => void remove(file.id, file.name)}
                >
                  Entfernen
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {list.length + hidden + unavailable === 0 && (
        <p className="text-muted text-sm">Hier liegt noch keine Datei.</p>
      )}
      <WithheldFiles held={{ hidden, unavailable }} />
      <UploadList scope={uploadScope} uploads={open} settled={onUploaded} />
      {canEdit && (
        <FilePicker
          place={{ workspaceId }}
          onPick={({ id }) => {
            if (!ids.includes(id)) void send([...ids, id], ids);
          }}
          onFiles={(chosen) => {
            for (const file of chosen) {
              startUpload(
                uploadScope,
                uploadUrl,
                file,
                onUploaded,
                maxBytes,
                "Diesen Eintrag gibt es hier nicht mehr.",
              );
            }
          }}
        />
      )}
      {canEdit && (
        <UndoBar
          text={removed?.text ?? null}
          failed={false}
          busy={busy}
          undoRef={undo}
          onUndo={
            removed && !removed.done
              ? async () => {
                  if (await send(removed.before, removed.after)) {
                    setRemoved({
                      ...removed,
                      text: "Wieder hinzugefügt.",
                      done: true,
                    });
                  }
                }
              : undefined
          }
          onClose={() => setRemoved(null)}
        />
      )}
    </Sheet>
  );
}
