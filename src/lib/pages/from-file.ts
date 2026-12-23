import type { Readable } from "node:stream";
import type { Actor } from "@/lib/auth/actor";
import { getDownload, getFile } from "@/lib/files";
import {
  isMarkdownName,
  MARKDOWN_FILE_MAX_BYTES,
  withoutMarkdownExtension,
} from "@/lib/files/rules";
import { splitDocument } from "./collab";
import {
  prepareNewContent,
  type ContentRefusal,
  type NewContent,
} from "./content-write";
import type { PagePlace } from "./read";
import { normalizePageTitle, PAGE_TITLE_MAX_LENGTH } from "./rules";
import { getPageCreation } from "./view";

/**
 * A new page from a Markdown file, in the place of the file. The file stays as it is, and later
 * changes of one do not reach the other. Reading needs project.view there, the page project.edit.
 */

export type FilePageRefusal =
  | ContentRefusal
  /** The virus scan blocked the file; only its uploader learns of it. */
  | { status: "blocked"; threat: string };

/** For createPage, converted already, so that no transaction waits for that. */
export type FilePageDraft = {
  workspaceId: string;
  place: PagePlace;
  page: {
    title: string;
    type: string;
    parentId: string | null;
    content: NewContent;
  };
};

const notMarkdown = (message: string): FilePageRefusal => ({
  status: "invalid",
  field: "fileId",
  message,
});

/** Null when there is more than the limit. */
async function readLimited(content: Readable): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  // Leaving the loop early destroys the stream.
  for await (const chunk of content as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MARKDOWN_FILE_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function titleFromName(name: string): string {
  const cut = (value: string) =>
    normalizePageTitle(value.slice(0, PAGE_TITLE_MAX_LENGTH).toWellFormed());
  // A file name always makes a title, ".md" alone as it is.
  return cut(withoutMarkdownExtension(name)) ?? cut(name)!;
}

/**
 * Reads the current version the actor sees and converts it. Without a type the page gets the first
 * active one of the workspace.
 */
export async function prepareFilePage(
  actor: Actor,
  fileId: string,
  input: { type?: string; parentId?: string | null } = {},
): Promise<{ status: "prepared"; draft: FilePageDraft } | FilePageRefusal> {
  const file = await getFile(actor, fileId, [
    "projectId",
    "teamspaceId",
    "size",
  ]);
  if (!file) return { status: "not_found" };
  const place: PagePlace = file.projectId
    ? { kind: "project", id: file.projectId }
    : { kind: "teamspace", id: file.teamspaceId! };
  const download = await getDownload(actor, fileId);
  if (download.status !== "ok") return download;
  const { name } = download.file;
  if (!isMarkdownName(download.file)) {
    return notMarkdown(
      "Only a Markdown file, with a name ending in .md or .markdown, becomes a page.",
    );
  }
  if (file.size! > MARKDOWN_FILE_MAX_BYTES) return { status: "too_large" };
  const bytes = await readLimited(await download.file.open());
  if (!bytes) return { status: "too_large" };
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return notMarkdown("The file is not valid UTF-8.");
  }
  const split = await splitDocument(text);
  if (!split.ok) return { status: "refused", error: split.error };
  const creation = await getPageCreation(actor, place);
  if (!creation) return { status: "not_found" };
  // Converting blank text gives no content, which createPage expects for that.
  const markdown = split.markdown.trim() === "" ? "" : split.markdown;
  const converted = await prepareNewContent(actor, place, markdown);
  if (converted.status !== "prepared") return converted;
  return {
    status: "prepared",
    draft: {
      workspaceId: creation.workspaceId,
      place,
      page: {
        title: split.title ?? titleFromName(name),
        // createPage refuses the empty one when the workspace has no active type.
        type: input.type ?? creation.types[0]?.id ?? "",
        parentId: input.parentId ?? null,
        content: converted.content,
      },
    },
  };
}
