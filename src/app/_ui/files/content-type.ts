import { fileContentPath } from "@/lib/auth/routes";
import type { FileEntry } from "@/lib/files/entries";
import { INLINE_CONTENT_TYPES, MEDIA_CONTENT_TYPES } from "@/lib/files/rules";
import type { IconName } from "../icons";

export const PDF = "application/pdf";

export const isImage = (contentType: string) =>
  INLINE_CONTENT_TYPES.has(contentType);
export const hasPreview = (contentType: string) =>
  isImage(contentType) ||
  contentType === PDF ||
  MEDIA_CONTENT_TYPES.has(contentType);

/** To show in place. The fragment makes a browser ask again after a new version. */
export const imageUrl = (
  file: string,
  version: number,
  contentPath = fileContentPath(file),
) => `${contentPath}?disposition=inline#v${version}`;

// shortcut: the original serves as thumbnail; make smaller ones once lists get slow.
export const THUMBNAIL_MAX_BYTES = 10 * 1024 * 1024;

/** The same for a small picture in a list, which does not count as opening the file. */
export const asThumbnail = (source: string) =>
  source.replace("#", "&purpose=thumbnail#");

export function iconOf({
  kind,
  contentType,
}: Pick<FileEntry, "kind" | "contentType">): IconName {
  if (kind === "folder") return "projects";
  if (contentType === PDF) return "page";
  return contentType && isImage(contentType) ? "image" : "file";
}
