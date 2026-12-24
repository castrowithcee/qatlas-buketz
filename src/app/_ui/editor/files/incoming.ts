/** Which files of the clipboard or of a drop are to be attached, and when the content beside them counts. */

const hasText = (html: string) =>
  new DOMParser().parseFromString(html, "text/html").body.textContent.trim() !==
  "";

/**
 * Office and browsers put a picture of what was copied beside the text: then the text counts. A file
 * manager puts the names of the files there, which are no text of their own.
 */
export function pastedFiles(data: DataTransfer | null): File[] | null {
  const files = [...(data?.files ?? [])];
  if (files.length === 0) return null;
  const html = data!.getData("text/html");
  if (html) return hasText(html) ? null : files;
  const names = new Set(files.map(({ name }) => name));
  const lines = data!.getData("text/plain").split(/[\r\n]+/);
  return lines.every((line) => !line.trim() || names.has(line.trim()))
    ? files
    : null;
}

/** HTML means it was dragged out of a web page: its pictures stay links. */
export function droppedFiles(data: DataTransfer | null): File[] | null {
  const files = [...(data?.files ?? [])];
  return files.length > 0 && !data!.getData("text/html") ? files : null;
}
