/** Saves what the address answers with; the session cookie goes along. */
export function download(href: string, name = "") {
  const link = document.createElement("a");
  link.href = href;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
}

/** Saves what is only in this tab. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  download(url, name);
  // The browser reads it after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Downloads are named after the board, without what no file system takes. */
export function fileNameOf(board: string, extension: string): string {
  const name = board
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 120);
  return `${name || "Board"}.${extension}`;
}
