import type { BaseImportFormat } from "@/lib/import/bases/rules";

/** The part of a file whose name and format tell what it is, before the upload. */

export const stemOf = (name: string) =>
  name.replace(/\.[^.]*$/, "").trim() || name.trim();

export const isZip = (name: string, head: string) =>
  /\.zip$/i.test(name) || head.startsWith("PK\u0003\u0004");

/** By the ending, else by the first character. A ZIP is the archive of a base. */
export function detectFormat(name: string, head: string): BaseImportFormat {
  if (isZip(name, head)) return "qatlas-one-base";
  if (/\.json$/i.test(name)) return "qatlas-one-base";
  if (/\.(csv|tsv)$/i.test(name)) return "csv";
  return head
    .replace(/^\uFEFF/, "")
    .trimStart()
    .startsWith("{")
    ? "qatlas-one-base"
    : "csv";
}

/** What the file calls its base, when it is small enough to be read in the browser. */
export function baseNameIn(text: string): string | null {
  try {
    const name = (JSON.parse(text) as { base?: { name?: unknown } }).base?.name;
    return typeof name === "string" && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}
