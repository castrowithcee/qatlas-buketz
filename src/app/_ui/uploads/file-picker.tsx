"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import { UploadList } from "./upload-list";
import {
  placeFilesUrl,
  removeUpload,
  startUpload,
  useUploads,
  type StoredUpload,
  type Upload,
  type UploadPlace,
} from "./uploads";

export type PickedFile = StoredUpload;

const SEARCH_DELAY_MS = 300;

type Query = { name: string; cursor: string | null; attempt: number };
type Answer = {
  query: Query;
  items: PickedFile[];
  next: string | null;
  failed: boolean;
};

/**
 * Chooses a file of a place, one that is there already or new ones from the device. onPick is called
 * once per file, for a new one after its upload, which goes on when the picker is closed.
 */
export function FilePicker({
  accountId,
  place,
  maxBytes,
  onPick,
  onFiles,
}: {
  accountId: string;
  place: UploadPlace;
  maxBytes: number;
  onPick: (file: PickedFile) => void;
  /** With it new files from the device are handed over instead of being uploaded here. */
  onFiles?: (files: File[]) => void;
}) {
  const url = placeFilesUrl(place);
  const scope = `${accountId}:${place.kind}:${place.id}`;
  const uploads = useUploads(scope);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState<Query>({
    name: "",
    cursor: null,
    attempt: 0,
  });
  const [answer, setAnswer] = useState<Answer | null>(null);
  const loading = answer?.query !== query;

  useEffect(() => {
    const abort = new AbortController();
    const { name, cursor } = query;
    const params = new URLSearchParams();
    if (name) params.set("name", name);
    if (cursor) params.set("cursor", cursor);
    const timer = setTimeout(
      async () => {
        try {
          const response = await fetch(
            `${url}${name ? "/search" : ""}?${params}`,
            { signal: abort.signal },
          );
          if (!response.ok) throw new Error(String(response.status));
          const page: { data: PickedFile[]; nextCursor: string | null } =
            await response.json();
          setAnswer((before) => ({
            query,
            items: [...(cursor ? (before?.items ?? []) : []), ...page.data],
            next: page.nextCursor,
            failed: false,
          }));
        } catch {
          if (abort.signal.aborted) return;
          setAnswer((before) => ({
            query,
            items: cursor ? (before?.items ?? []) : [],
            next: cursor,
            failed: true,
          }));
        }
      },
      name && !cursor ? SEARCH_DELAY_MS : 0,
    );
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [url, query]);

  const reload = () =>
    setQuery(({ name, attempt }) => ({
      name,
      cursor: null,
      attempt: attempt + 1,
    }));
  const settled = (upload?: Upload) => {
    if (!upload?.stored) return reload();
    removeUpload(scope, upload.key);
    const { id, name, contentType, scanStatus } = upload.stored;
    onPick({ id, name, contentType, scanStatus });
  };

  return (
    <div className="flex flex-col gap-3">
      <Button
        icon="upload"
        className="self-start"
        onClick={() => input.current!.click()}
      >
        Neue Datei hochladen
      </Button>
      {/* Without accept, so that a phone offers camera, photo library and files. */}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Dateien zum Hochladen"
        onChange={(event) => {
          const chosen = [...(event.target.files ?? [])];
          if (onFiles) onFiles(chosen);
          else {
            for (const file of chosen) {
              startUpload(scope, url, file, settled, maxBytes);
            }
          }
          // The same file can be chosen again.
          event.target.value = "";
        }}
      />
      <UploadList scope={scope} url={url} uploads={uploads} settled={settled} />
      <Field
        label="Vorhandene Datei nach Namen suchen"
        type="search"
        maxLength={FILE_NAME_MAX_LENGTH}
        onChange={(event) =>
          setQuery({
            name: event.target.value.trim(),
            cursor: null,
            attempt: 0,
          })
        }
      />
      {answer && answer.items.length > 0 && (
        <ul aria-label="Vorhandene Dateien" className="flex flex-col">
          {answer.items.map(({ id, name, contentType, scanStatus }) => (
            <li key={id}>
              <Button
                look="quiet"
                icon="file"
                className="w-full !justify-start break-all"
                disabled={scanStatus === "blocked"}
                onClick={() => onPick({ id, name, contentType, scanStatus })}
              >
                {name}
                {scanStatus === "pending" && " (wird geprüft)"}
                {scanStatus === "unscanned" && " (ungeprüft)"}
                {scanStatus === "blocked" && " (gesperrt)"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {loading && <Notice>Dateien werden geladen.</Notice>}
      {!loading && answer.failed && (
        <>
          <Notice tone="error">
            Die Dateien konnten nicht geladen werden.
          </Notice>
          <Button
            className="self-start"
            onClick={() => setQuery({ ...query, attempt: query.attempt + 1 })}
          >
            Erneut laden
          </Button>
        </>
      )}
      {!loading && !answer.failed && answer.items.length === 0 && (
        <p className="text-muted text-sm">
          {query.name ? "Keine Datei gefunden." : "Noch keine Dateien."}
        </p>
      )}
      {!loading && !answer.failed && answer.next && (
        <Button
          look="quiet"
          className="self-start"
          onClick={() => setQuery({ ...query, cursor: answer.next })}
        >
          Weitere Dateien laden
        </Button>
      )}
    </div>
  );
}
