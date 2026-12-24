import type { BaseImportFormat } from "@/lib/import/bases/rules";

/** The part of a file whose name and format tell what it is, before the upload. */

export const stemOf = (name: string) =>
  name.replace(/\.[^.]*$/, "").trim() || name.trim();

/** By the ending, else by the first character. Null for a ZIP, which the import does not take. */
export function detectFormat(
  name: string,
  head: string,
): BaseImportFormat | null {
  if (/\.zip$/i.test(name) || head.startsWith("PK\u0003\u0004")) return null;
  if (/\.json$/i.test(name)) return "buketz-base";
  if (/\.(csv|tsv)$/i.test(name)) return "csv";
  return head
    .replace(/^\uFEFF/, "")
    .trimStart()
    .startsWith("{")
    ? "buketz-base"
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
