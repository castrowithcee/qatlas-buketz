import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { openPage, renderPage, type Source, type StoredPage } from "./collab";
import { selectRevision } from "./content-sql";
import { selectTitles } from "./content-titles";
import type { Heading } from "./format/html";
import { UUID } from "./read";

export const CONTENT_FORMATS = ["markdown", "html", "json"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

/**
 * The current content in UTF-8; null when the actor does not see the page. Objects it points to
 * have their title only if the actor may see them. No connection is held while it is converted.
 * Throws a ConversionError when there is no time for that.
 */
export async function readPageContent(
  actor: Actor,
  pageId: string,
  format: ContentFormat,
  { embedded = false } = {},
): Promise<{
  revision: number;
  body: Uint8Array<ArrayBuffer>;
  /** Only with embedded HTML. */
  headings?: Heading[];
} | null> {
  if (!UUID.test(pageId)) return null;
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, pageId),
  );
  if (!stored) return null;
  const { current: revision, placeId, source } = stored;
  if (!source) throw new Error("The stored page cannot be read");
  return {
    revision,
    ...(await convertContent(actor, placeId, source, format, embedded)),
  };
}

/** Stored content of a page in the place, in the format and as the actor may see it. */
export async function convertContent(
  actor: Actor,
  placeId: string,
  source: Source | StoredPage,
  format: ContentFormat,
  embedded = false,
): Promise<{ body: Uint8Array<ArrayBuffer>; headings?: Heading[] }> {
  const opened = await openPage(source);
  if (!opened.ok) throw new Error("The stored page cannot be read");
  const { page, targets } = opened;
  if (format === "json") return { body: page };
  const titles =
    targets.length === 0
      ? []
      : await withActingAccount(actor, (client) =>
          selectTitles(client, placeId, targets),
        );
  const rendered = await renderPage({ page, as: format, titles, embedded });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return { body: rendered.text, headings: rendered.headings };
}
