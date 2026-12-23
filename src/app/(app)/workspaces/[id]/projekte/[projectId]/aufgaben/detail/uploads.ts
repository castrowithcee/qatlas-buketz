import { useSyncExternalStore } from "react";

/**
 * The running uploads of the open tasks. They live outside the components, so that closing the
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
  /** Id of the new attachment. */
  attachment?: string;
};

type Settled = () => void;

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

export function useUploads(scope: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => uploads.get(scope) ?? NONE,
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

function failure(request: XMLHttpRequest): Partial<Upload> {
  const failed = (message: string, retryable = false) => ({
    status: "failed" as const,
    message,
    retryable,
  });
  let field: unknown;
  try {
    field = JSON.parse(request.responseText).error.field;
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
      return failed("Die Aufgabe gibt es hier nicht mehr.");
    case 413:
      return failed("Die Datei ist zu groß.");
    case 429:
      return failed("Zu viele Anfragen. Warte einen Moment.", true);
    default:
      return failed("Der Server konnte die Datei nicht speichern.", true);
  }
}

function send(scope: string, url: string, upload: Upload, settled: Settled) {
  const request = new XMLHttpRequest();
  const { key, file, name } = upload;
  requests.set(key, request);
  request.open("POST", `${url}?name=${encodeURIComponent(name)}`);
  request.setRequestHeader("Idempotency-Key", key);
  request.upload.onprogress = (event) => {
    if (event.lengthComputable) {
      change(scope, key, { progress: event.loaded / event.total });
    }
  };
  request.onloadend = () => {
    // Aborted ones are gone already.
    if (requests.get(key) !== request) return;
    requests.delete(key);
    if (request.status !== 201) return change(scope, key, failure(request));
    let attachment: string | undefined;
    try {
      attachment = JSON.parse(request.responseText).id;
    } catch {
      // Stored all the same; the refreshed list shows it.
    }
    change(scope, key, { status: "done", progress: 1, attachment });
    settled();
  };
  request.send(file);
}

export function startUpload(
  scope: string,
  url: string,
  file: File,
  settled: Settled,
  maxBytes: number,
) {
  const upload: Upload = {
    key: `ui-attach-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file,
    name: file.name || "Eingefügte Datei",
    progress: 0,
    status: "running",
  };
  const tooLarge = file.size > maxBytes;
  set(scope, [
    ...(uploads.get(scope) ?? NONE),
    tooLarge
      ? { ...upload, status: "failed", message: "Die Datei ist zu groß." }
      : upload,
  ]);
  if (!tooLarge) send(scope, url, upload, settled);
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
