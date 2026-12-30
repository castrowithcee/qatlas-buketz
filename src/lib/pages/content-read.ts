import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { selectPreviewCards } from "@/lib/link-previews";
import {
  openPage,
  renderPage,
  type RenderInput,
  type Source,
  type StoredPage,
  type Target,
} from "./collab";
import { selectRevision } from "./content-sql";
import { selectFileStates } from "../files/states";
import { selectTitles } from "./content-titles";
import type { Heading } from "./format/html";
import { UUID } from "./read";

type Opened = {
  placeId: string;
  page: Uint8Array<ArrayBuffer>;
  targets: Target[];
  links: string[];
  shortIds: Target[];
};

/** Titles and scan states that come besides those of what the actor sees. */
export type OwnTitles = {
  titles: RenderInput["titles"];
  scans: NonNullable<RenderInput["scans"]>;
};
const NOTHING_OWN: OwnTitles = { titles: [], scans: [] };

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
  {
    section,
    ...how
  }: Pick<RenderInput, "embedded" | "live"> & { section?: string } = {},
): Promise<{
  revision: number;
  body: Uint8Array<ArrayBuffer>;
  /** Only with embedded HTML. */
  headings?: Heading[];
} | null> {
  const opened = await openCurrent(actor, pageId, section);
  if (!opened) return null;
  const { revision } = opened;
  return { revision, ...(await render(actor, opened, format, how)) };
}

/** The content of a version of a page in the place, in the format and as the actor may see it. */
export async function convertContent(
  actor: Actor,
  placeId: string,
  source: Source | StoredPage,
  format: ContentFormat,
  how: Pick<RenderInput, "embedded" | "live"> = {},
  /** What the place does not show, such as other pages of a template. */
  own: OwnTitles = NOTHING_OWN,
): Promise<{ body: Uint8Array<ArrayBuffer>; headings?: Heading[] }> {
  const opened = await openPage(source);
  if (!opened.ok) throw new Error("The stored page cannot be read");
  return render(actor, { ...opened, placeId }, format, how, own);
}

async function render(
  actor: Actor,
  opened: Opened,
  format: ContentFormat,
  how: Pick<RenderInput, "embedded" | "live">,
  own = NOTHING_OWN,
) {
  const { page } = opened;
  if (format === "json") return { body: page };
  // Everywhere else a short id is only text.
  const isShown = format === "html" && how.embedded;
  const titles = await titlesOf(actor, {
    ...opened,
    targets: [...opened.targets, ...(isShown ? opened.shortIds : [])],
  });
  const scans = format === "html" ? await scansOf(actor, opened) : [];
  const previews = format === "html" ? await previewsOf(actor, opened) : [];
  const rendered = await renderPage({
    page,
    as: format,
    titles: [...titles, ...own.titles],
    scans: [...scans, ...own.scans],
    previews,
    ...how,
  });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return { body: rendered.text, headings: rendered.headings };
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
  const { page, targets, links, shortIds } = opened;
  return { revision, placeId, page, targets, links, shortIds };
}

async function scansOf(actor: Actor, { targets }: Opened) {
  const files = targets.filter(({ kind }) => kind === "file");
  return files.length === 0
    ? []
    : withActingAccount(actor, (client) =>
        selectFileStates(
          client,
          files.map(({ id }) => id),
        ),
      );
}

async function previewsOf(actor: Actor, { placeId, links }: Opened) {
  if (links.length === 0) return [];
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ workspaceId: string }>(
      `SELECT workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [placeId],
    );
    return rows[0]
      ? selectPreviewCards(client, rows[0].workspaceId, links)
      : [];
  });
}

async function titlesOf(
  actor: Actor,
  { placeId, targets }: Pick<Opened, "placeId" | "targets">,
) {
  return targets.length === 0
    ? []
    : withActingAccount(actor, (client) =>
        selectTitles(client, placeId, targets),
      );
}
