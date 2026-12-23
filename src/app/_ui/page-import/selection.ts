import { MARKDOWN_EXTENSION } from "@/lib/import/pages/collection";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  SOURCE_MAX_LENGTH,
} from "@/lib/import/pages/rules";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";

/** What the browser makes of the chosen files before anything is sent. */

export type Chosen = Pick<File, "name" | "size" | "webkitRelativePath">;

export type Selection<F extends Chosen = File> =
  | {
      ok: true;
      /** path is null for an archive. */
      uploads: { file: F; path: string | null }[];
      archive: boolean;
      /** Suggested name of the source, empty when there is none to take. */
      source: string;
      bytes: number;
      /** Hidden and system files, which are not sent. */
      left: number;
    }
  | { ok: false; message: string };

const MB = 1024 * 1024;

const isLeftOut = (path: string) => {
  const segments = path.split("/");
  return (
    segments.some((part) => part.startsWith(".") || part === "__MACOSX") ||
    /^(?:thumbs\.db|desktop\.ini)$/i.test(segments.at(-1)!)
  );
};

const asSource = (name: string) => name.trim().slice(0, SOURCE_MAX_LENGTH);

const isZip = (file: Chosen) => /\.zip$/i.test(file.name);

export function prepareSelection<F extends Chosen>(
  files: readonly F[],
  maxFileBytes: number,
): Selection<F> {
  const refused = (message: string) => ({ ok: false as const, message });
  if (files.length === 0)
    return refused("Wähle ein ZIP, Dateien oder einen Ordner.");
  const isFolder = files.some((file) => file.webkitRelativePath);
  if (!isFolder && files.some(isZip)) {
    if (files.length > 1) {
      return refused("Wähle entweder ein einzelnes ZIP oder einzelne Dateien.");
    }
    const file = files[0]!;
    const limit = Math.min(MAX_INPUT_BYTES, maxFileBytes);
    if (file.size > limit) {
      return refused(
        `Das ZIP ist größer als ${Math.floor(limit / MB)} MB. Teile die Sammlung in mehrere Importe.`,
      );
    }
    return {
      ok: true,
      uploads: [{ file, path: null }],
      archive: true,
      source: asSource(file.name.replace(/\.zip$/i, "")),
      bytes: file.size,
      left: 0,
    };
  }
  // The folder itself is left out, as the single folder around a ZIP is.
  const all = files.map((file) => ({
    file,
    path: file.webkitRelativePath
      ? file.webkitRelativePath.split("/").slice(1).join("/")
      : file.name,
  }));
  const uploads = all.filter(({ path }) => !isLeftOut(path));
  if (!uploads.some(({ path }) => MARKDOWN_EXTENSION.test(path))) {
    return refused("Darin ist keine Markdown-Datei mit der Endung .md.");
  }
  if (uploads.length > MAX_IMPORT_FILES) {
    return refused(
      `Das sind mehr als ${MAX_IMPORT_FILES} Dateien. Packe die Sammlung in ein ZIP und lade das hoch.`,
    );
  }
  const large = uploads.filter(({ file }) => file.size > maxFileBytes);
  if (large.length > 0) {
    return refused(
      `${large.length === 1 ? "Eine Datei ist" : `${large.length} Dateien sind`} größer als ${Math.floor(maxFileBytes / MB)} MB, zum Beispiel „${large[0]!.path}“. Nimm sie heraus und wähle erneut.`,
    );
  }
  const bytes = uploads.reduce((sum, { file }) => sum + file.size, 0);
  if (bytes > MAX_IMPORT_BYTES) {
    return refused(
      `Zusammen sind es mehr als ${MAX_IMPORT_BYTES / MB} MB. Teile die Sammlung in mehrere Importe.`,
    );
  }
  return {
    ok: true,
    uploads,
    archive: false,
    source: asSource(files[0]!.webkitRelativePath.split("/")[0] ?? ""),
    bytes,
    left: all.length - uploads.length,
  };
}
