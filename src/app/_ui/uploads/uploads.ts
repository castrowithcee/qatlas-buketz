import type { PlaceKind } from "@/lib/permissions";
import { useSyncExternalStore } from "react";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import type { ScanStatus } from "@/lib/files/shown";
import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";

/**
 * The running uploads of the page, by scope. They live outside the components, so that closing a
 * sheet does not end them and their outcome is still there when it opens again.
 */
export type Upload = {
  /** Also the Idempotency-Key, so that sending again never stores the file twice. */
  key: string;
  file: File;
  name: string;
  /** From 0 to 1 of the content sent. */
  progress: number;
  status: "running" | "done" | "failed";
  message?: string;
  retryable?: boolean;
  /** What the server answered about the new file or attachment. */
  stored?: StoredUpload;
  /** Message for a target that no longer exists. */
  gone: string;
  /** Where it goes. */
  url: string;
  /** Of a new version of a file: the version it follows. */
  basedOn?: number;
};

export type StoredUpload = {
  id: string;
  name: string;
  /** Determined by the server from the content. */
  contentType: string;
  scanStatus: ScanStatus;
};

type Settled = (upload: Upload) => void;

export type UploadPlace = { kind: PlaceKind; id: string };

export const placeFilesUrl = ({ kind, id }: UploadPlace) =>
  `/api/v1/${kind === "personal" ? "personal-area" : kind}s/${id}/files`;

/** Whether a drag carries files from the device. */
export const hasFiles = ({
  dataTransfer,
}: {
  dataTransfer: DataTransfer | null;
}) => dataTransfer !== null && dataTransfer.types.includes("Files");

const uploads = new Map<string, readonly Upload[]>();
const requests = new Map<string, XMLHttpRequest>();
const listeners = new Set<() => void>();
const NONE: readonly Upload[] = [];

function set(scope: string, list: readonly Upload[]) {
  if (list.length > 0) uploads.set(scope, list);
  else uploads.delete(scope);
  listeners.forEach((listener) => listener());
}

const change = (scope: string, key: string, more: Partial<Upload>) =>
  set(
    scope,
    (uploads.get(scope) ?? NONE).map((entry) =>
      entry.key === key ? { ...entry, ...more } : entry,
    ),
  );

export function subscribeUploads(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const uploadsOf = (scope: string) => uploads.get(scope) ?? NONE;

export function useUploads(scope: string) {
  return useSyncExternalStore(
    subscribeUploads,
    () => uploadsOf(scope),
    () => NONE,
  );
}

export function removeUpload(scope: string, key: string) {
  requests.get(key)?.abort();
  requests.delete(key);
  set(
    scope,
    (uploads.get(scope) ?? NONE).filter((entry) => entry.key !== key),
  );
}

function failure(request: XMLHttpRequest, gone: string): Partial<Upload> {
  const failed = (message: string, retryable = false) => ({
    status: "failed" as const,
    message,
    retryable,
  });
  let field: unknown;
  let code: unknown;
  try {
    ({ field, code } = JSON.parse(request.responseText).error);
  } catch {
    // Not an answer of the API, such as from a proxy in front.
  }
  switch (request.status) {
    case 0:
      return failed("Die Verbindung wurde unterbrochen.", true);
    case 400:
      return failed(
        field === "name"
          ? "Der Dateiname ist nicht erlaubt. Benenne die Datei um."
          : "Die Datei wurde nicht angenommen.",
      );
    case 401:
      return failed("Du bist nicht mehr angemeldet.", true);
    case 403:
      return failed("Dafür fehlt dir die Berechtigung.");
    case 404:
      return failed(gone);
    case 409:
      if (code === "version_conflict") {
        return failed(
          "Inzwischen gibt es eine neuere Version. Sieh sie dir an und lade deine danach erneut hoch.",
        );
      }
      if (field === "file") {
        return failed(
          `Hier sind höchstens ${MAX_ENTRY_FILES} Dateien möglich, auch verborgene und solche im Papierkorb zählen.`,
        );
      }
      // Only an archived place; a repetition that is still running answers 409 as well.
      return field === "place" || code === "conflict"
        ? failed("Der Ort ist archiviert und nimmt keine Dateien auf.")
        : failed("Der Server konnte die Datei nicht speichern.", true);
    case 413:
      return failed("Die Datei ist zu groß.");
    case 429:
      return failed("Zu viele Anfragen. Warte einen Moment.", true);
    case 507:
      return failed(STORAGE_LIMIT_MESSAGE, true);
    default:
      return failed("Der Server konnte die Datei nicht speichern.", true);
  }
}

function send(scope: string, url: string, upload: Upload, settled: Settled) {
  const request = new XMLHttpRequest();
  const { key, file, name, basedOn } = upload;
  requests.set(key, request);
  const named = `${url}${url.includes("?") ? "&" : "?"}name=${encodeURIComponent(name)}`;
  // A name with a new version would rename the file.
  request.open("POST", basedOn === undefined ? named : url);
  request.setRequestHeader("Idempotency-Key", key);
  if (basedOn !== undefined) {
    request.setRequestHeader("If-Match", String(basedOn));
  }
  request.upload.onprogress = (event) => {
    if (event.lengthComputable) {
      change(scope, key, { progress: event.loaded / event.total });
    }
  };
  request.onloadend = () => {
    // Aborted ones are gone already.
    if (requests.get(key) !== request) return;
    requests.delete(key);
    if (request.status !== 201) {
      return change(scope, key, failure(request, upload.gone));
    }
    let stored: StoredUpload | undefined;
    try {
      stored = JSON.parse(request.responseText);
    } catch {
      // Stored all the same; a reloaded list shows it.
    }
    const done = { status: "done" as const, progress: 1, stored };
    change(scope, key, done);
    settled({ ...upload, ...done });
  };
  request.send(file);
}

/** Uploads a file by POST to url. Returns the key of its entry. */
export function startUpload(
  scope: string,
  url: string,
  file: File,
  settled: Settled,
  maxBytes: number,
  gone = "Diesen Ort gibt es nicht mehr.",
  /** Of a new version: the one it follows, and the name of the file. */
  version?: { of: number; name: string },
): string {
  const upload: Upload = {
    key: `ui-upload-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file,
    name: version?.name ?? (file.name || "Eingefügte Datei"),
    progress: 0,
    status: "running",
    gone,
    url,
    ...(version && { basedOn: version.of }),
  };
  const tooLarge = file.size > maxBytes;
  set(scope, [
    ...(uploads.get(scope) ?? NONE),
    tooLarge
      ? { ...upload, status: "failed", message: "Die Datei ist zu groß." }
      : upload,
  ]);
  if (!tooLarge) send(scope, url, upload, settled);
  return upload.key;
}

export function retryUpload(
  scope: string,
  url: string,
  upload: Upload,
  settled: Settled,
) {
  change(scope, upload.key, {
    status: "running",
    progress: 0,
    message: undefined,
  });
  send(scope, url, upload, settled);
}
