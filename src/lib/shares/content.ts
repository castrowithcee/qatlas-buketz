import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { sharedFileContentPath, sharedPagePath } from "@/lib/auth/routes";
import { withActingAccount } from "@/lib/db";
import { selectFileStates, type FileState } from "@/lib/files/states";
import { selectPreviewCards } from "@/lib/link-previews";
import { openPage, renderPage, type Target } from "@/lib/pages/collab";
import { selectRevision } from "@/lib/pages/content-sql";
import { selectTitles, type TargetTitle } from "@/lib/pages/content-titles";
import type { Heading } from "@/lib/pages/format/html";
import { toPageBody, type PageBody } from "@/lib/pages/view";
import { withSharedPages } from "./access";
import { SHARED_FILES } from "./files";
import type { SharedContentFormat } from "./formats";
import { isShared, selectSharedPlace } from "./page";
import { UUID } from "./shared";

/** The content of a shared page, without anything that tells what lies around it. */

/** `content`: of a file that the page shows, the address of its content. It has no `href`. */
export type SharedTitle = TargetTitle & { content?: string };

type Named = { titles: SharedTitle[]; states: FileState[] };

/**
 * What the actor may know of the objects that a shared page points to: those it sees by itself, the
 * pages that are shared with it, and the files that the page shows. All others are left out, also
 * those that are deleted for good. Not inside withSharedPages.
 */
export async function selectSharedTitles(
  client: PoolClient,
  page: { id: string; placeId: string; workspaceId?: string },
  targets: Target[],
): Promise<Named> {
  const titles: SharedTitle[] = (
    await selectTitles(client, page.placeId, targets, page.workspaceId)
  ).filter(({ title }) => title !== null);
  const idsOf = (kind: Target["kind"], of: Target[]) =>
    of.filter((it) => it.kind === kind && UUID.test(it.id)).map(({ id }) => id);
  const states = await selectFileStates(client, idsOf("file", titles));
  const seen = new Set(titles.map(({ kind, id }) => `${kind} ${id}`));
  const rest = targets.filter(({ kind, id }) => !seen.has(`${kind} ${id}`));
  const pages = idsOf("page", rest);
  const files = idsOf("file", rest);
  if (pages.length + files.length === 0) return { titles, states };
  await withSharedPages(client, async () => {
    const shared = await client.query<{
      id: string;
      title: string;
      workspaceId: string;
    }>(
      `SELECT p.id, p.title, p.workspace_id AS "workspaceId" FROM page p
        WHERE p.id = ANY ($1::uuid[]) AND ${isShared("p.id")}`,
      [pages],
    );
    const shown = await client.query<FileState & { title: string }>(
      `SELECT f.id, v.name AS title, v.scan_state AS state
         FROM ${SHARED_FILES} AND f.id = ANY ($2::uuid[])`,
      [page.id, files],
    );
    const pageOf = new Map(shared.rows.map((row) => [row.id, row]));
    const fileOf = new Map(shown.rows.map((row) => [row.id, row]));
    for (const target of rest) {
      const id = target.id.toLowerCase();
      const found = target.kind === "page" && pageOf.get(id);
      if (found) {
        const href = sharedPagePath(found.workspaceId, id);
        titles.push({ ...target, title: found.title, href });
      }
      const file = target.kind === "file" && fileOf.get(id);
      if (file) {
        const content = sharedFileContentPath(page.id, id);
        titles.push({ ...target, title: file.title, content });
        if (file.state !== "clean") {
          states.push({ id: target.id, state: file.state });
        }
      }
    }
  });
  return { titles, states };
}

async function readNamed(
  actor: Actor,
  pageId: string,
  targets: Target[],
): Promise<Named> {
  const nothing = { titles: [], states: [] };
  if (!UUID.test(pageId)) return nothing;
  return withActingAccount(actor, async (client) => {
    const page = await withSharedPages(client, () =>
      selectSharedPlace(client, pageId),
    );
    if (!page) return nothing;
    return selectSharedTitles(client, { ...page, id: pageId }, targets);
  });
}

/** The titles for a shared page that is open in an editor. Empty when it is not shared. */
export const readSharedTitles = async (
  actor: Actor,
  pageId: string,
  targets: Target[],
): Promise<SharedTitle[]> => (await readNamed(actor, pageId, targets)).titles;

/** The same for the state of its files, without those that are clean. */
export const readSharedFileStates = async (
  actor: Actor,
  pageId: string,
  files: string[],
): Promise<FileState[]> => {
  const targets = files.map((id) => ({ kind: "file" as const, id }));
  return (await readNamed(actor, pageId, targets)).states;
};

export type SharedContent = {
  /** The one a change is based on, null for whoever may not edit: it counts the changes. */
  revision: number | null;
  /** In UTF-8. */
  body: Uint8Array<ArrayBuffer>;
  /** Only with embedded HTML. */
  headings?: Heading[];
};

/**
 * The current content as the actor may see it, never the stored one. Null when the page is not
 * shared with the actor. Throws a ConversionError when there is no time to convert it.
 */
export async function readSharedPageContent(
  actor: Actor,
  pageId: string,
  format: SharedContentFormat,
  { embedded = false }: { embedded?: boolean } = {},
): Promise<SharedContent | null> {
  if (!UUID.test(pageId)) return null;
  const stored = await withActingAccount(actor, (client) =>
    withSharedPages(client, async () => {
      const page = await selectSharedPlace(client, pageId);
      const revision = page && (await selectRevision(client, pageId));
      return revision && { ...page, ...revision };
    }),
  );
  if (!stored) return null;
  const opened = stored.source && (await openPage(stored.source));
  if (!opened?.ok) throw new Error("The stored page cannot be read");
  const { page, targets, links, shortIds } = opened;
  const { titles, states, previews } = await withActingAccount(
    actor,
    async (client) => ({
      ...(await selectSharedTitles(client, { ...stored, id: pageId }, [
        ...targets,
        ...(format === "html" && embedded ? shortIds : []),
      ])),
      previews:
        format === "html"
          ? await selectPreviewCards(client, stored.workspaceId, links)
          : [],
    }),
  );
  const rendered = await renderPage({
    page,
    as: format,
    titles,
    scans: states,
    previews,
    embedded,
    closedFor: readAuthEnv().publicUrl.origin,
  });
  if (!rendered.ok) throw new Error("The stored page is not valid");
  return {
    revision: stored.canEdit ? stored.current : null,
    body: rendered.text,
    ...(rendered.headings && { headings: rendered.headings }),
  };
}

/** The content as a page of the interface shows it. */
export const getSharedPageBody = (
  actor: Actor,
  pageId: string,
): Promise<PageBody | null> =>
  toPageBody(readSharedPageContent(actor, pageId, "html", { embedded: true }));
