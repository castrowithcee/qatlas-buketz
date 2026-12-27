/** Sends the contents of an import one after the other, waiting when the API asks to. */

import { STORAGE_LIMIT_MESSAGE } from "../storage-limit-text";

export type UploadItem = { file: Blob; path: string | null; key: string };

export type UploadOutcome =
  | { status: "done" }
  | { status: "aborted" }
  /** done: how many went through before. */
  | { status: "failed"; done: number; message: string };

/** Repeats after "too many requests" or "not now", each after the time that was asked for. */
const MAX_WAITS = 30;

const failureText = (status: number) => {
  switch (status) {
    case 0:
      return "Die Verbindung wurde unterbrochen.";
    case 401:
      return "Du bist nicht mehr angemeldet. Melde dich neu an und versuche es erneut.";
    case 403:
      return "Dafür fehlt dir die Berechtigung.";
    case 404:
      return "Diesen Import gibt es nicht mehr, oder dir fehlt jetzt die Berechtigung.";
    case 409:
      return "Der Import nimmt nichts mehr an. Beginne einen neuen.";
    case 413:
      return "Die Datei ist zu groß, oder der Import hat zu viele oder zu große Dateien.";
    case 400:
      return "Ein Dateiname oder Pfad ist nicht erlaubt. Benenne ihn um und beginne neu.";
    case 429:
    case 503:
      return "Der Server ist ausgelastet. Versuche es gleich erneut.";
    case 507:
      return STORAGE_LIMIT_MESSAGE;
    default:
      return "Der Server konnte die Datei nicht speichern.";
  }
};

function send(
  url: string,
  item: UploadItem,
  signal: AbortSignal,
  onSent: (share: number) => void,
): Promise<{ status: number; retryAfter: number }> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    request.open("POST", url);
    request.setRequestHeader("Idempotency-Key", item.key);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onSent(event.loaded / event.total);
    };
    request.onloadend = () => {
      signal.removeEventListener("abort", abort);
      resolve({
        status: request.status,
        retryAfter: Number(request.getResponseHeader("Retry-After")) || 0,
      });
    };
    signal.addEventListener("abort", abort);
    request.send(item.file);
  });
}

const pause = (seconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, seconds * 1000);
    signal.addEventListener("abort", end);
  });

export async function uploadAll(
  importId: string,
  items: readonly UploadItem[],
  {
    signal,
    from = 0,
    onProgress,
    onWait,
    urlOf = (item) =>
      `/api/v1/page-imports/${importId}${
        item.path === null
          ? "/archive"
          : `/files?path=${encodeURIComponent(item.path)}`
      }`,
  }: {
    signal: AbortSignal;
    /** Index of the first one to send, for going on after a failure. */
    from?: number;
    /** Contents done, with the share of the one being sent. */
    onProgress: (done: number) => void;
    /** Seconds the upload now waits, 0 when it goes on. */
    onWait: (seconds: number) => void;
    /** Where a content goes, unless it is one of a page import. */
    urlOf?: (item: UploadItem) => string;
  },
): Promise<UploadOutcome> {
  for (let at = from; at < items.length; at++) {
    for (let waits = 0; ; waits++) {
      if (signal.aborted) return { status: "aborted" };
      const { status, retryAfter } = await send(
        urlOf(items[at]!),
        items[at]!,
        signal,
        (share) => onProgress(at + share),
      );
      if (signal.aborted) return { status: "aborted" };
      if (status === 201) break;
      if ((status !== 429 && status !== 503) || waits >= MAX_WAITS) {
        return { status: "failed", done: at, message: failureText(status) };
      }
      const seconds = retryAfter || 5;
      onWait(seconds);
      await pause(seconds, signal);
      onWait(0);
    }
    onProgress(at + 1);
  }
  return { status: "done" };
}
