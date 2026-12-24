import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { listBoards, readBoardForExport, type BoardCursor } from "@/lib/boards";
import {
  getPage,
  listPages,
  readPageContent,
  type PageCursor,
  type PagePlace,
} from "@/lib/pages";
import { hasPlacePermission, hasProjectPermission } from "@/lib/permissions";
import { getPersonal } from "@/lib/personal";
import { getProject } from "@/lib/projects";
import { getTeamspace } from "@/lib/teamspaces";
import { pageFile, projectFile } from "./frontmatter";
import { safeBaseName, uniqueNames } from "./names";
import type { Download } from "./tasks";
import { zip } from "./zip";

const PAGE_SIZE = 100;
type Listed = { id: string; title: string; type: string; hasChildren: boolean };

async function names(
  actor: Actor,
  workspaceId: string,
  catalog: "page-types" | "project-statuses",
) {
  const workspace = await getWorkspaceCatalogs(actor, workspaceId);
  return new Map(
    workspace?.catalogs[catalog].map(({ id, name }) => [id, name]),
  );
}

/** The Markdown of one page; null when the actor does not see it. */
async function markdownOf(
  actor: Actor,
  page: Pick<Listed, "id" | "title" | "type">,
  types: Map<string, string>,
): Promise<Buffer | null> {
  const content = await readPageContent(actor, page.id, "markdown");
  return (
    content &&
    pageFile({ ...page, type: types.get(page.type) ?? "" }, content.body)
  );
}

/** One page as a Markdown file; null when the actor does not see it. */
export async function exportPage(
  actor: Actor,
  pageId: string,
): Promise<{ fileName: string; body: Buffer } | null> {
  const page = await getPage(actor, pageId, [
    "id",
    "title",
    "type",
    "projectId",
    "teamspaceId",
    "personalId",
  ]);
  if (!page) return null;
  const place = page.projectId
    ? await getProject(actor, page.projectId)
    : page.teamspaceId
      ? await getTeamspace(actor, page.teamspaceId)
      : await getPersonal(actor, page.personalId!);
  if (!place) return null;
  const body = await markdownOf(
    actor,
    page as Listed,
    await names(actor, place.workspaceId, "page-types"),
  );
  return body && { fileName: `${safeBaseName(page.title!, "Seite")}.md`, body };
}

/** Every page of a place, level by level. */
async function* allPages(actor: Actor, place: PagePlace) {
  const parents: (string | null)[] = [null];
  // The array grows while it is walked.
  for (const parentId of parents) {
    let after: PageCursor | null = null;
    do {
      const level = await listPages(actor, place, {
        parentId,
        limit: PAGE_SIZE,
        after,
        fields: ["id", "title", "type", "hasChildren"],
      });
      // A page that was moved or deleted meanwhile.
      if (level.status === "unknown_parent") break;
      if (level.status !== "ok") throw new Error("The place cannot be read");
      for (const page of level.items as Listed[]) {
        if (page.hasChildren) parents.push(page.id);
        yield page;
      }
      after = level.next;
    } while (after);
  }
}

async function* pageFiles(
  actor: Actor,
  place: PagePlace,
  types: Map<string, string>,
  unique: ReturnType<typeof uniqueNames>,
) {
  for await (const page of allPages(actor, place)) {
    const data = await markdownOf(actor, page, types);
    if (data) {
      yield { name: unique(safeBaseName(page.title, "Seite"), ".md"), data };
    }
  }
}

/** Every board of a place by name, each as an `.excalidraw` file. */
async function* boardFiles(
  actor: Actor,
  place: PagePlace,
  unique: ReturnType<typeof uniqueNames>,
) {
  let after: BoardCursor | null = null;
  do {
    const page: Awaited<ReturnType<typeof listBoards>> = await listBoards(
      actor,
      place,
      { limit: PAGE_SIZE, after, fields: ["id", "name"] },
    );
    if (!page) throw new Error("The place cannot be read");
    for (const { id, name } of page.items) {
      // Of a place that may be private itself: nothing the account sees is left out.
      const board = await readBoardForExport(actor, id!, "own");
      // Moved or deleted meanwhile.
      if (!board) continue;
      const base = safeBaseName(name!, "Board");
      yield board.content === null
        ? {
            name: unique(`${base} (nicht lesbar)`, ".txt"),
            data: Buffer.from(
              `Der gespeicherte Inhalt des Boards „${name}“ (${id}) lässt sich nicht lesen und fehlt deshalb in diesem Export.\n`,
            ),
          }
        : {
            name: unique(base, ".excalidraw"),
            data: Buffer.from(board.content),
          };
    }
    after = page.next;
  } while (after);
}

/** The pages of a teamspace as a ZIP of Markdown files, and its boards; null without project.view. */
export async function exportTeamspacePages(
  actor: Actor,
  teamspaceId: string,
): Promise<Download | null> {
  const teamspace = await getTeamspace(actor, teamspaceId);
  if (
    !teamspace ||
    !(await hasPlacePermission("teamspace", actor, teamspaceId, "project.view"))
  ) {
    return null;
  }
  const types = await names(actor, teamspace.workspaceId, "page-types");
  async function* files() {
    const unique = uniqueNames();
    const place = { kind: "teamspace", id: teamspaceId } as const;
    yield* pageFiles(actor, place, types, unique);
    yield* boardFiles(actor, place, unique);
  }
  return {
    fileName: `${safeBaseName(teamspace.name, "Teamspace")}.zip`,
    chunks: zip(files()),
  };
}

/**
 * The pages of a project as a ZIP of Markdown files, with its boards, and Projekt.md for the project itself; null
 * without project.view.
 */
export async function exportProjectPages(
  actor: Actor,
  projectId: string,
): Promise<Download | null> {
  const project = await getProject(actor, projectId);
  if (
    !project ||
    !(await hasProjectPermission(actor, projectId, "project.view"))
  ) {
    return null;
  }
  const types = await names(actor, project.workspaceId, "page-types");
  const statuses = await names(actor, project.workspaceId, "project-statuses");
  const about = projectFile({
    ...project,
    status: statuses.get(project.statusId ?? "") ?? null,
    lead: project.lead?.name ?? null,
    links: project.webLinks,
  });

  async function* files() {
    const unique = uniqueNames();
    yield { name: unique("Projekt", ".md"), data: about };
    const place = { kind: "project", id: projectId } as const;
    yield* pageFiles(actor, place, types, unique);
    yield* boardFiles(actor, place, unique);
  }
  return {
    fileName: `${safeBaseName(project.name, "Projekt")}-Dokumentation.zip`,
    chunks: zip(files()),
  };
}
