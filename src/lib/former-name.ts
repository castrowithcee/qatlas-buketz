/**
 * Up to version 0.4.0 the app was called Buketz, and what it wrote then carries that name: exports, mentions in comments
 * and TXT records of domains. All of it stays readable. Nothing new is written with it.
 */

const FORMER_FORMAT = /^buketz-(?=(?:base|page|workspace)$)/;
const FORMER_SOURCE =
  /^buketz:(?=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$)/i;

/** The name of a format as it is written today. Whatever is no former name stays. */
export const currentFormat = (format: unknown): unknown =>
  typeof format === "string"
    ? format.replace(FORMER_FORMAT, "qatlas-one-")
    : format;

/** The same for where an exported base comes from, so that it is the same base before and after the change. */
export const currentSource = (source: unknown): unknown =>
  typeof source === "string"
    ? source.replace(FORMER_SOURCE, "qatlas-one:")
    : source;

/** A document as an export of today would name itself. */
export const withCurrentName = <T extends object>(document: T): T => ({
  ...document,
  ...("format" in document && { format: currentFormat(document.format) }),
  ...("source" in document && { source: currentSource(document.source) }),
});
