"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Field, Notice } from "@/app/_ui/form";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import { placeFilesUrl, type StoredUpload, type UploadPlace } from "./uploads";

export type PickedFile = StoredUpload;

const SEARCH_DELAY_MS = 300;

type Query = { name: string; cursor: string | null; attempt: number };
type Answer = {
  query: Query;
  items: PickedFile[];
  next: string | null;
  failed: boolean;
};

type Listed = Omit<PickedFile, "name"> & { name?: string; title?: string };

/** Where the files are listed and searched. The search of a workspace tells their names alone. */
function listOf(
  place: UploadPlace | { workspaceId: string },
  name: string,
): [string, URLSearchParams] {
  if ("workspaceId" in place) {
    const params = new URLSearchParams({
      kind: "file",
      workspace: place.workspaceId,
      titleOnly: "true",
      fields: "id,title",
      ...(name && { q: name }),
    });
    return ["/api/v1/search", params];
  }
  const params = new URLSearchParams(name ? { name } : {});
  return [`${placeFilesUrl(place)}${name ? "/search" : ""}`, params];
}

/**
 * Chooses a file of a place or of a whole workspace, one that is there already (onPick) or new ones
 * from the device (onFiles, where that is offered).
 */
export function FilePicker({
  place,
  onPick,
  onFiles,
}: {
  place: UploadPlace | { workspaceId: string };
  onPick: (file: PickedFile) => void;
  onFiles?: (files: File[]) => void;
}) {
  const from = "workspaceId" in place ? place.workspaceId : place.id;
  const current = useRef(place);
  useEffect(() => {
    current.current = place;
  });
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
    const [url, params] = listOf(current.current, name);
    if (cursor) params.set("cursor", cursor);
    const timer = setTimeout(
      async () => {
        try {
          const response = await fetch(`${url}?${params}`, {
            signal: abort.signal,
          });
          if (!response.ok) throw new Error(String(response.status));
          const page: { data: Listed[]; nextCursor: string | null } =
            await response.json();
          setAnswer((before) => ({
            query,
            items: [
              ...(cursor ? (before?.items ?? []) : []),
              ...page.data.map(({ title, ...file }) => ({
                ...file,
                name: file.name ?? title ?? "",
              })),
            ],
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
  }, [from, query]);

  return (
    <div className="flex flex-col gap-3">
      {onFiles && (
        <>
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
              onFiles([...(event.target.files ?? [])]);
              // The same file can be chosen again.
              event.target.value = "";
            }}
          />
        </>
      )}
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
