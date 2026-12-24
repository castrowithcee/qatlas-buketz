/**
 * Boards as files in the browser: what is downloaded, and what is checked and sent when an
 * `.excalidraw` file is read in. The server checks everything itself.
 */

import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { MAX_ELEMENTS, MAX_FILE_BYTES } from "@/lib/boards/format/limits";
import { BOARD_NAME_MAX_LENGTH, normalizeBoardName } from "@/lib/boards/rules";
import { loadPicture, type BoardFileContent } from "../board/load-surface";

const count = (value: number) => value.toLocaleString("de-DE");

const TOO_LARGE = `Die Datei ist zu groß. Ein Board nimmt Dateien bis ${count(MAX_FILE_BYTES / 1_000_000)} MB.`;
const TOO_MANY = `Die Datei hat zu viele Elemente. Ein Board hat höchstens ${count(MAX_ELEMENTS)}.`;
const INVALID = "Das ist keine gültige .excalidraw-Datei.";
const CHANGED =
  "Das Board wurde inzwischen geändert. Wähle die Datei noch einmal, dann siehst du den neuen Stand als Grundlage.";

/** Downloads are named after the board, without what no file system takes. */
export function fileNameOf(board: string, extension: string): string {
  const name = board
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return `${name || "Board"}.${extension}`;
}

/** The name of a board that is made from a file. */
export const boardNameOf = (fileName: string) =>
  normalizeBoardName(
    fileName
      .replace(/\.(excalidraw|json)$/i, "")
      .slice(0, BOARD_NAME_MAX_LENGTH),
  ) ?? "Neues Board";

export type ReadFile =
  | { ok: true; text: string; content: BoardFileContent }
  | { ok: false; message: string };

/** What can be told before the file is sent. */
export async function readFile(file: Blob): Promise<ReadFile> {
  if (file.size > MAX_FILE_BYTES) return { ok: false, message: TOO_LARGE };
  const text = await file.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, message: INVALID };
  }
  const content = data as Partial<BoardFileContent> & {
    type?: unknown;
    version?: unknown;
  };
  if (
    content?.type !== "excalidraw" ||
    content.version !== 2 ||
    !Array.isArray(content.elements)
  ) {
    return { ok: false, message: INVALID };
  }
  const shown = content.elements.filter(
    (element) => !(element as { isDeleted?: unknown })?.isDeleted,
  );
  if (shown.length > MAX_ELEMENTS) return { ok: false, message: TOO_MANY };
  return { ok: true, text, content: content as BoardFileContent };
}

/** For a person, from what the API answers. */
export function refusalOf(status: number, code: string, field?: string) {
  if (code === "board_too_large") return TOO_MANY;
  if (status === 413) {
    return field === "files"
      ? "Ein Bild in der Datei ist zu groß. Nichts wurde geändert."
      : TOO_LARGE;
  }
  if (code === "unsupported_image") {
    return "Ein Bild in der Datei wurde abgewiesen. Möglich sind PNG, JPEG, GIF und WebP. Nichts wurde geändert.";
  }
  if (code === "unknown_file") {
    return "Die Datei nennt Bilder, die es an diesem Ort nicht gibt. Nichts wurde geändert.";
  }
  if (code === "element_conflict" || code === "revision_expired") {
    return CHANGED;
  }
  if (status === 422 || status === 400) return INVALID;
  if (status === 401) return "Du bist abgemeldet. Melde dich erneut an.";
  if (status === 403) return "Dafür fehlt dir die Berechtigung.";
  if (status === 404) {
    return "Dieses Board gibt es nicht mehr, oder du siehst es nicht.";
  }
  if (status === 409) return "Der Ort ist archiviert. Nichts wurde geändert.";
  if (status === 429) {
    return "Das waren gerade zu viele Anfragen. Versuche es gleich noch einmal.";
  }
  return "Die Datei ließ sich nicht einlesen. Versuche es noch einmal.";
}

const boardUrl = (id: string) => `${API_V1_PREFIX}boards/${id}`;

async function messageOf(response: Response) {
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: string; field?: string };
  } | null;
  return refusalOf(
    response.status,
    body?.error?.code ?? "",
    body?.error?.field,
  );
}

/** The revision that a file replaces, or why there is none. */
export async function revisionOf(
  id: string,
): Promise<{ revision: number } | { message: string }> {
  try {
    const response = await fetch(`${boardUrl(id)}/elements?limit=1`);
    if (!response.ok) return { message: await messageOf(response) };
    const revision = /\d+/.exec(response.headers.get("etag") ?? "")?.[0];
    return revision ? { revision: Number(revision) } : { message: NO_ANSWER };
  } catch {
    return { message: NO_ANSWER };
  }
}

/** Replaces the content of a board. Null when done, else what to say. */
export async function replaceContent(
  id: string,
  text: string,
  revision: number,
): Promise<string | null> {
  try {
    const response = await fetch(`${boardUrl(id)}/content`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "If-Match": `"${revision}"`,
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: text,
    });
    return response.ok ? null : await messageOf(response);
  } catch {
    return NO_ANSWER;
  }
}

function download(href: string, name: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

export type DownloadFormat = "excalidraw" | "svg" | "png";

/** Null when the download has begun, else what to say. */
export async function downloadBoard(
  { id, name }: { id: string; name: string },
  format: DownloadFormat,
): Promise<string | null> {
  const file = fileNameOf(name, format);
  if (format !== "png") {
    const path = format === "svg" ? "svg" : "content";
    download(`${boardUrl(id)}/${path}`, file);
    return null;
  }
  try {
    const response = await fetch(`${boardUrl(id)}/content`);
    if (!response.ok) return await messageOf(response);
    const content = (await response.json()) as BoardFileContent;
    const draw = await loadPicture();
    const url = URL.createObjectURL(await draw(content));
    download(url, file);
    // The browser reads it after the click has returned.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return null;
  } catch {
    return "Das Bild ließ sich nicht erstellen. Lade das Board als SVG herunter.";
  }
}
