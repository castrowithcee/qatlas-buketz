import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { openPage, renderPage } from "./collab";
import { selectRevision } from "./content-sql";
import { selectTitles } from "./content-titles";
import type { Heading } from "./format/html";
import { UUID } from "./read";

export const CONTENT_FORMATS = ["markdown", "html", "json"] as const;
export type ContentFormat = (typeof CONTENT_FORMATS)[number];

/**
 * The current content in UTF-8, of the whole page or of one section; null when the actor does not
 * see the page or it has no such section. Objects it points to
 * have their title only if the actor may see them. No connection is held while it is converted.
 * Throws a ConversionError when there is no time for that.
 */
export async function readPageContent(
  actor: Actor,
  pageId: string,
  format: ContentFormat,
  { embedded = false, section }: { embedded?: boolean; section?: string } = {},
): Promise<{
  revision: number;
  body: Uint8Array<ArrayBuffer>;
  /** Only with embedded HTML. */
  headings?: Heading[];
} | null> {
  const opened = await openCurrent(actor, pageId, section);
  if (!opened) return null;
  const { revision, page } = opened;
  if (format === "json") return { revision, body: page };
  const titles = await titlesOf(actor, opened);
  const rendered = await renderPage({ page, as: format, titles, embedded });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return { revision, body: rendered.text, headings: rendered.headings };
}

/** The headings of the current content; null when the actor does not see the page. */
export async function readPageOutline(
  actor: Actor,
  pageId: string,
): Promise<{ revision: number; headings: Heading[] } | null> {
  const opened = await openCurrent(actor, pageId);
  if (!opened) return null;
  const { revision, page } = opened;
  const titles = await titlesOf(actor, opened);
  const rendered = await renderPage({ page, as: "outline", titles });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return { revision, headings: rendered.headings! };
}

async function openCurrent(actor: Actor, pageId: string, section?: string) {
  if (!UUID.test(pageId)) return null;
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, pageId),
  );
  if (!stored) return null;
  const { current: revision, placeId, source } = stored;
  const opened = source && (await openPage({ ...source, section }));
  if (opened && !opened.ok && opened.error.code === "unknown_section") {
    return null;
  }
  if (!opened?.ok) throw new Error("The stored page cannot be read");
  return { revision, placeId, page: opened.page, targets: opened.targets };
}

async function titlesOf(
  actor: Actor,
  { placeId, targets }: NonNullable<Awaited<ReturnType<typeof openCurrent>>>,
) {
  return targets.length === 0
    ? []
    : withActingAccount(actor, (client) =>
        selectTitles(client, placeId, targets),
      );
}
