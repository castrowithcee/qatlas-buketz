import type { Actor } from "@/lib/auth/actor";
import { listBoardsForExport, readBoardForExport } from "@/lib/boards";
import { CATALOGS, listCatalogPage, type Catalog } from "@/lib/catalogs";
import type { EntryCursor } from "@/lib/db/entries";
import {
  listFieldsPage,
  listOptionsPage,
  listProjectFieldAccounts,
  listProjectFieldsPage,
  type NameCursor,
  type PositionCursor,
} from "@/lib/fields";
import {
  listFileFoldersForExport,
  listFilesForExport,
  listFileVersionsForExport,
} from "@/lib/files";
import {
  listPagesForExport,
  listPageVersionsForExport,
  readPageForExport,
  readPageVersionForExport,
} from "@/lib/pages";
import { listPrivateProjectIds, listProjectsForExport } from "@/lib/projects";
import { getSymbolForExport } from "@/lib/symbols/export";
import {
  listCommentsForExport,
  listHistoryForExport,
  listSections,
  listTasksForExport,
  listVersionsForExport,
} from "@/lib/tasks";
import { listTeamspacesPage } from "@/lib/teamspaces";
import { allPages, entriesByOwner, RawJson, StreamedList } from "./json";

/**
 * The lists of the export of a workspace. Each one reads page by page, inside the snapshot and
 * through the operations of the area that owns the data, whose access checks apply. The entries
 * are part of the format, src/lib/api/endpoints/workspace-export.ts describes them.
 */

export type ExportContext = {
  actor: Actor;
  workspaceId: string;
  /**
   * Throws unless the actor still has access to all of the places. To be awaited before what belongs
   * to them is written: the snapshot itself never notices that a right has ended.
   */
  enterPlaces: (placeIds: string[]) => Promise<void>;
  /** Learns of every version of a file that the list of files names as the current one. */
  onFile?: (fileId: string, version: number) => void;
};

const PAGE = 100;
/** Their descriptions can be long. */
const PROJECT_PAGE = 20;
const TASK_PAGE = 200;
// Pages of what belongs to the tasks of one page. The longer an entry can be, the fewer of them.
const COMMENT_PAGE = 100;
const HISTORY_PAGE = 200;
const VERSION_PAGE = 20;
const PAGE_PAGE = 50;
const FILE_PAGE = 200;
/** Only a change needs it. JSON has no undefined, so it is left out. */
const WITHOUT_VERSION = { version: undefined };

/** The symbol with its image, which is small. Null without one. */
export async function exportedSymbol(actor: Actor, id: string) {
  const symbol = await getSymbolForExport(actor, id);
  const image = symbol?.image;
  return (
    symbol && {
      ...symbol,
      image: image
        ? {
            contentType: image.contentType,
            data: image.content.toString("base64"),
          }
        : null,
    }
  );
}

async function* catalog({ actor, workspaceId }: ExportContext, name: Catalog) {
  for await (const entry of allPages((after: PositionCursor | null) =>
    listCatalogPage(actor, workspaceId, name, { limit: PAGE, after }),
  )) {
    yield { ...entry, ...WITHOUT_VERSION };
  }
}

async function* options(
  { actor, workspaceId }: ExportContext,
  fieldId: string,
) {
  for await (const option of allPages((after: PositionCursor | null) =>
    listOptionsPage(actor, workspaceId, fieldId, { limit: PAGE, after }),
  )) {
    yield { ...option, ...WITHOUT_VERSION };
  }
}

async function* fields(context: ExportContext) {
  const { actor, workspaceId } = context;
  const left = new Set(await listPrivateProjectIds(actor, workspaceId));
  for await (const field of allPages((after: NameCursor | null) =>
    listFieldsPage(actor, workspaceId, { limit: PAGE, after }),
  )) {
    // A field that a project in a personal area has for itself.
    if (field.projectId !== null && left.has(field.projectId)) continue;
    yield {
      ...field,
      ...WITHOUT_VERSION,
      options: new StreamedList(options(context, field.id)),
    };
  }
}

async function* projectFields({ actor }: ExportContext, projectId: string) {
  let accounts: { id: string; name: string }[] | undefined;
  for await (const bound of allPages((after: PositionCursor | null) =>
    listProjectFieldsPage(actor, projectId, { limit: PAGE, after }),
  )) {
    const { id, fieldId, target, required, defaultValue, type } = bound;
    const isPerson = type === "person" && defaultValue !== null;
    if (isPerson) accounts ??= await listProjectFieldAccounts(actor, projectId);
    yield {
      id,
      fieldId,
      target,
      required,
      defaultValue: isPerson
        ? (accounts!.find((account) => account.id === defaultValue) ?? null)
        : defaultValue,
    };
  }
}

async function* sections({ actor }: ExportContext, projectId: string) {
  for await (const { id, name } of allPages((after: PositionCursor | null) =>
    listSections(actor, projectId, { limit: PAGE, after }),
  )) {
    yield { id, name };
  }
}

async function* projects(context: ExportContext) {
  const { actor, workspaceId, enterPlaces } = context;
  for await (const project of allPages((after: string | null) =>
    listProjectsForExport(actor, workspaceId, { limit: PROJECT_PAGE, after }),
  )) {
    await enterPlaces([project.id]);
    yield {
      ...project,
      symbol: await exportedSymbol(actor, project.id),
      sections: new StreamedList(sections(context, project.id)),
      fields: new StreamedList(projectFields(context, project.id)),
    };
  }
}

async function* teamspaces({ actor, workspaceId, enterPlaces }: ExportContext) {
  for (const archived of [false, true]) {
    for await (const teamspace of allPages((after: NameCursor | null) =>
      listTeamspacesPage(actor, workspaceId, { archived, limit: PAGE, after }),
    )) {
      await enterPlaces([teamspace.id]);
      const { id, name, description, responsibleGroup } = teamspace;
      const symbol = await exportedSymbol(actor, id);
      yield { id, name, description, archived, responsibleGroup, symbol };
    }
  }
}

async function* tasks({ actor, workspaceId, enterPlaces }: ExportContext) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listTasksForExport(actor, workspaceId, {
      limit: TASK_PAGE,
      after,
    });
    return { items: [items], next };
  })) {
    await enterPlaces([
      ...new Set(page.flatMap(({ task }) => task.projects.map(({ id }) => id))),
    ]);
    const all = page.map(({ task }) => task.id);
    const withHistory = page
      .filter(({ seesHistory }) => seesHistory)
      .map(({ task }) => task.id);
    const comments = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listCommentsForExport(actor, all, { limit: COMMENT_PAGE, after }),
      ),
    );
    const history = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listHistoryForExport(actor, withHistory, {
          limit: HISTORY_PAGE,
          after,
        }),
      ),
    );
    const versions = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listVersionsForExport(actor, withHistory, {
          limit: VERSION_PAGE,
          after,
        }),
      ),
    );
    for (const { task, seesHistory } of page) {
      yield {
        ...task,
        comments: new StreamedList(comments(task.id)),
        history: seesHistory ? new StreamedList(history(task.id)) : null,
        versions: seesHistory ? new StreamedList(versions(task.id)) : null,
      };
    }
  }
}

async function* pages({ actor, workspaceId, enterPlaces }: ExportContext) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listPagesForExport(actor, workspaceId, {
      limit: PAGE_PAGE,
      after,
    });
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page.map((item) => item.page)));
    const withHistory = page
      .filter(({ seesHistory }) => seesHistory)
      .map((item) => item.page.id);
    const versions = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listPageVersionsForExport(actor, withHistory, {
          limit: PAGE,
          after,
        }),
      ),
    );
    for (const { page: found, seesHistory } of page) {
      yield {
        ...found,
        symbol: await exportedSymbol(actor, found.id),
        ...rawContent(await readPageForExport(actor, found.id)),
        versions: seesHistory
          ? new StreamedList(withContent(actor, found.id, versions(found.id)))
          : null,
      };
    }
  }
}

async function* boards({ actor, workspaceId, enterPlaces }: ExportContext) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listBoardsForExport(actor, workspaceId, {
      limit: PAGE_PAGE,
      after,
    });
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page));
    for (const board of page) {
      const content = await readBoardForExport(actor, board.id);
      if (!content) throw new Error("A listed board cannot be read");
      yield {
        ...board,
        symbol: await exportedSymbol(actor, board.id),
        ...rawContent(content),
      };
    }
  }
}

const rawContent = <T extends { content: string | null }>(found: T) => ({
  ...found,
  content: found.content === null ? null : new RawJson(found.content),
});

/** One content at a time, because each can have some megabytes. */
async function* withContent<T extends { number: number }>(
  actor: Actor,
  pageId: string,
  versions: AsyncIterable<T>,
) {
  for await (const version of versions) {
    const content = await readPageVersionForExport(
      actor,
      pageId,
      version.number,
    );
    yield { ...version, ...rawContent(content) };
  }
}

async function* fileFolders(context: ExportContext) {
  const { actor, workspaceId, enterPlaces } = context;
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listFileFoldersForExport(actor, workspaceId, {
      limit: FILE_PAGE,
      after,
    });
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page));
    yield* page;
  }
}

async function* files(context: ExportContext) {
  const { actor, workspaceId, enterPlaces, onFile } = context;
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listFilesForExport(actor, workspaceId, {
      limit: FILE_PAGE,
      after,
    });
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page.map(({ file }) => file)));
    const versions = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listFileVersionsForExport(
          actor,
          page
            .filter(({ seesVersions }) => seesVersions)
            .map(({ file }) => file.id),
          { limit: FILE_PAGE, after },
        ),
      ),
    );
    for (const { file, seesVersions } of page) {
      onFile?.(file.id, file.version);
      yield {
        ...file,
        versions: seesVersions ? new StreamedList(versions(file.id)) : null,
      };
    }
  }
}

const placesOf = (
  items: { projectId: string | null; teamspaceId: string | null }[],
) => [
  ...new Set(
    items.map(({ projectId, teamspaceId }) => (projectId ?? teamspaceId)!),
  ),
];

/** The lists of the document in the order in which they are written, after its head. */
export function workspaceLists(context: ExportContext) {
  return {
    catalogs: Object.fromEntries(
      CATALOGS.map((name) => [name, new StreamedList(catalog(context, name))]),
    ),
    fields: new StreamedList(fields(context)),
    projects: new StreamedList(projects(context)),
    teamspaces: new StreamedList(teamspaces(context)),
    tasks: new StreamedList(tasks(context)),
    pages: new StreamedList(pages(context)),
    boards: new StreamedList(boards(context)),
    fileFolders: new StreamedList(fileFolders(context)),
    files: new StreamedList(files(context)),
  };
}
