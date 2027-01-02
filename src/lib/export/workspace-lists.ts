import type { Actor } from "@/lib/auth/actor";
import { listAgentsForExport } from "@/lib/agents/export";
import { listBasesPage, type BasePageCursor } from "@/lib/bases";
import {
  listBoardsForExport,
  listBoardVersionsForExport,
  readBoardForExport,
  readBoardVersionForExport,
} from "@/lib/boards";
import { listCatalogPage } from "@/lib/catalogs";
import { listEntryLists } from "@/lib/catalogs/lists";
import { LISTED_CATALOGS, type ListedCatalog } from "@/lib/catalogs/rules";
import type { ExportedChat } from "@/lib/chat";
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
  listPageTypes,
  listPageVersionsForExport,
  readPageForExport,
  readPageVersionForExport,
} from "@/lib/pages";
import type { ExportScope } from "@/lib/places/private";
import { listPrivateProjectIds, listProjectsForExport } from "@/lib/projects";
import { getSymbolForExport, type ExportedSymbol } from "@/lib/symbols/export";
import {
  listCommentsForExport,
  listHistoryForExport,
  listSections,
  listTaskReferencesForExport,
  listTasksForExport,
  listUsedEntriesForExport,
  listVersionsForExport,
  type HistoryEntry,
} from "@/lib/tasks";
import { listTeamspacesPage } from "@/lib/teamspaces";
import {
  listTemplateEntriesForExport,
  listTemplatesForExport,
  type ExportedPart,
} from "@/lib/templates/export";
import type { FileVersion } from "./archive";
import { chatList } from "./chats";
import { allPages, entriesByOwner, RawJson, StreamedList } from "./json";
import { EXPORTED_CATALOGS, type ExportedCatalog } from "./workspace-format";

/**
 * The lists of the export of a workspace. Each one reads page by page, inside the snapshot and
 * through the operations of the area that owns the data, whose access checks apply. The entries
 * are part of the format, src/lib/api/endpoints/workspace-export.ts describes them.
 */

export type ExportContext = {
  actor: Actor;
  workspaceId: string;
  /** own: about the own personal area with its projects instead of the places of the team. */
  scope?: ExportScope;
  /**
   * Throws unless the actor still has access to all of the places. To be awaited before what belongs
   * to them is written: the snapshot itself never notices that a right has ended.
   */
  enterPlaces: (placeIds: string[]) => Promise<void>;
  /** The same for channels and direct conversations. */
  enterChats: (chatIds: string[]) => Promise<void>;
  /** Learns of every version of a file that the list of files names as the current one. */
  onFile?: (file: FileVersion) => void;
  /** Learns of every board of the list of boards. */
  onBoard?: (board: ListedBoard) => void;
  /** Learns of every channel and direct conversation and tells where an archive has it as Markdown. */
  onChat?: (chat: ExportedChat) => string;
};

export type ListedBoard = { id: string; name: string; placeId: string };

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

/**
 * The catalog entries, fields and own projects that the export names, by id. As many as there are at
 * most, however large the export is.
 */
type Named = Set<string>;
/** Takes the ids out of a value of the history as well, which can be a list or an object. */
function noteIds(named: Named, value: unknown): void {
  if (typeof value === "string") named.add(value);
  else if (typeof value === "object" && value !== null) {
    for (const entry of Object.values(value)) noteIds(named, entry);
  }
}
const OF_CATALOGS = ["status", "type", "labels"];
const CUSTOM_FIELD = "customFields.";
async function* notingChanges(
  named: Named,
  history: AsyncIterable<HistoryEntry>,
) {
  for await (const entry of history) {
    if (OF_CATALOGS.includes(entry.field)) {
      noteIds(named, [entry.oldValue, entry.newValue]);
    } else if (entry.field.startsWith(CUSTOM_FIELD)) {
      named.add(entry.field.slice(CUSTOM_FIELD.length));
    }
    yield entry;
  }
}
async function* notingPageEntries<
  T extends { labels: string[]; type: string; customFields: object },
>(named: Named, versions: AsyncIterable<T>) {
  for await (const version of versions) {
    noteIds(named, [
      version.labels,
      version.type,
      Object.keys(version.customFields),
    ]);
    yield version;
  }
}

/** At most as many as a workspace can have, so they are read at once. */
async function* agents({ actor, workspaceId, enterPlaces }: ExportContext) {
  for (const agent of await listAgentsForExport(actor, workspaceId)) {
    const places = agent.places.map(({ id }) => id);
    if (places.length > 0) await enterPlaces(places);
    yield agent;
  }
}

/** The symbol with its image, which is small. Null without one. */
export async function exportedSymbol(actor: Actor, id: string) {
  return symbolJson(await getSymbolForExport(actor, id));
}

function symbolJson(symbol: ExportedSymbol | null) {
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

const privateProjects = async ({ actor, workspaceId }: ExportContext) =>
  new Set(await listPrivateProjectIds(actor, workspaceId));

const entryLists = (
  { actor, workspaceId }: ExportContext,
  name: ListedCatalog,
) =>
  allPages((after: string | null) =>
    listEntryLists(actor, workspaceId, name, { limit: PAGE, after }),
  );

/**
 * The lists of statuses or types that the account sees. Those of projects in personal areas are only part of the export
 * of the own one, which has the lists that something before them names.
 */
async function* lists(
  context: ExportContext,
  name: ListedCatalog,
  named: Named,
) {
  const own = context.scope === "own";
  const left = own ? new Set<string>() : await privateProjects(context);
  for await (const { id, name: title, projectId } of entryLists(
    context,
    name,
  )) {
    if (projectId !== null && left.has(projectId)) continue;
    if (own && !named.has(id) && !named.has(projectId ?? "")) continue;
    yield { id, name: title, projectId };
  }
}

/**
 * The lists whose entries are not part of the export as a whole: for the team those of projects in personal areas,
 * of which only what stands at a task is there, and for the own area those that own projects have for themselves,
 * which are there as a whole.
 */
async function specialLists(
  context: ExportContext,
  name: ExportedCatalog,
  named: Named,
): Promise<Set<string>> {
  const found = new Set<string>();
  const listed = LISTED_CATALOGS.find((catalog) => catalog === name);
  if (!listed) return found;
  const projects =
    context.scope === "own" ? named : await privateProjects(context);
  for await (const { id, projectId } of entryLists(context, listed)) {
    if (projectId !== null && projects.has(projectId)) found.add(id);
  }
  return found;
}

async function* catalog(
  context: ExportContext,
  name: ExportedCatalog,
  named: Named,
) {
  const { actor, workspaceId, scope } = context;
  const special = await specialLists(context, name, named);
  const used =
    scope !== "own" && special.size > 0
      ? await listUsedEntriesForExport(actor, workspaceId, [...special])
      : new Set<string>();
  for await (const entry of allPages((after: PositionCursor | null) =>
    name === "page-types"
      ? listPageTypes(actor, workspaceId, { limit: PAGE, after })
      : listCatalogPage(actor, workspaceId, name, { limit: PAGE, after }),
  )) {
    const listId = "listId" in entry ? entry.listId : undefined;
    const isSpecial = listId !== undefined && special.has(listId);
    if (scope === "own") {
      if (!named.has(entry.id) && !isSpecial) continue;
      if (listId) named.add(listId);
    } else if (isSpecial && !used.has(entry.id)) continue;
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

async function* fields(context: ExportContext, named: Named) {
  const { actor, workspaceId, scope } = context;
  const left = new Set(
    scope === "own" ? [] : await listPrivateProjectIds(actor, workspaceId),
  );
  for await (const field of allPages((after: NameCursor | null) =>
    listFieldsPage(actor, workspaceId, { limit: PAGE, after }),
  )) {
    // A field that a project in a personal area has for itself.
    if (field.projectId !== null && left.has(field.projectId)) continue;
    if (
      scope === "own" &&
      !named.has(field.id) &&
      !named.has(field.projectId ?? "")
    ) {
      continue;
    }
    yield {
      ...field,
      ...WITHOUT_VERSION,
      options: new StreamedList(options(context, field.id)),
    };
  }
}

async function* projectFields(
  { actor }: ExportContext,
  projectId: string,
  named: Named,
) {
  let accounts: { id: string; name: string }[] | undefined;
  for await (const bound of allPages((after: PositionCursor | null) =>
    listProjectFieldsPage(actor, projectId, { limit: PAGE, after }),
  )) {
    const { id, fieldId, target, required, alwaysShown, defaultValue, type } =
      bound;
    named.add(fieldId);
    const isPerson = type === "person" && defaultValue !== null;
    if (isPerson) accounts ??= await listProjectFieldAccounts(actor, projectId);
    yield {
      id,
      fieldId,
      target,
      required,
      alwaysShown,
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

async function* projects(context: ExportContext, named: Named) {
  const { actor, workspaceId, scope, enterPlaces } = context;
  for await (const project of allPages((after: string | null) =>
    listProjectsForExport(
      actor,
      workspaceId,
      { limit: PROJECT_PAGE, after },
      scope,
    ),
  )) {
    await enterPlaces([project.id]);
    noteIds(named, [
      project.id,
      project.statusId,
      project.statusListId,
      project.typeListId,
      Object.keys(project.customFields),
    ]);
    yield {
      ...project,
      symbol: await exportedSymbol(actor, project.id),
      sections: new StreamedList(sections(context, project.id)),
      fields: new StreamedList(projectFields(context, project.id, named)),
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

async function* tasks(
  { actor, workspaceId, scope, enterPlaces }: ExportContext,
  named: Named,
) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listTasksForExport(
      actor,
      workspaceId,
      { limit: TASK_PAGE, after },
      scope,
    );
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
        listHistoryForExport(
          actor,
          withHistory,
          { limit: HISTORY_PAGE, after },
          scope,
        ),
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
      const { status, type, labels, customFields } = task;
      noteIds(named, [status, type, labels, Object.keys(customFields)]);
      yield {
        ...task,
        comments: new StreamedList(comments(task.id)),
        history: seesHistory
          ? new StreamedList(notingChanges(named, history(task.id)))
          : null,
        versions: seesHistory ? new StreamedList(versions(task.id)) : null,
      };
    }
  }
}

async function* taskReferences({ actor, workspaceId }: ExportContext) {
  yield* allPages((after: string | null) =>
    listTaskReferencesForExport(actor, workspaceId, {
      limit: TASK_PAGE,
      after,
    }),
  );
}

async function* pages(
  { actor, workspaceId, scope, enterPlaces }: ExportContext,
  named: Named,
) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listPagesForExport(
      actor,
      workspaceId,
      { limit: PAGE_PAGE, after },
      scope,
    );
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
      noteIds(named, [
        found.labels,
        found.type,
        Object.keys(found.customFields),
      ]);
      yield {
        ...found,
        symbol: await exportedSymbol(actor, found.id),
        ...rawContent(await readPageForExport(actor, found.id, scope)),
        versions: seesHistory
          ? new StreamedList(
              withContent(
                notingPageEntries(named, versions(found.id)),
                ({ number }) =>
                  readPageVersionForExport(actor, found.id, number, scope),
              ),
            )
          : null,
      };
    }
  }
}

async function* boards({
  actor,
  workspaceId,
  scope,
  enterPlaces,
  onBoard,
}: ExportContext) {
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listBoardsForExport(
      actor,
      workspaceId,
      { limit: PAGE_PAGE, after },
      scope,
    );
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page.map(({ board }) => board)));
    const versions = entriesByOwner(
      allPages((after: EntryCursor | null) =>
        listBoardVersionsForExport(
          actor,
          page
            .filter(({ seesHistory }) => seesHistory)
            .map(({ board }) => board.id),
          { limit: PAGE, after },
        ),
      ),
    );
    for (const { board, seesHistory } of page) {
      const { id, name } = board;
      onBoard?.({ id, name, placeId: placesOf([board])[0]! });
      const content = await readBoardForExport(actor, id, scope);
      if (!content) throw new Error("A listed board cannot be read");
      yield {
        ...board,
        symbol: await exportedSymbol(actor, id),
        ...rawContent(content),
        versions: seesHistory
          ? new StreamedList(
              withContent(versions(id), async ({ number }) => {
                const found = await readBoardVersionForExport(
                  actor,
                  id,
                  number,
                  scope,
                );
                if (!found) throw new Error("A listed version cannot be read");
                return found;
              }),
            )
          : null,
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
  versions: AsyncIterable<T>,
  read: (version: T) => Promise<{ content: string | null }>,
) {
  for await (const version of versions) {
    yield { ...version, ...rawContent(await read(version)) };
  }
}

async function* fileFolders(context: ExportContext) {
  const { actor, workspaceId, scope, enterPlaces } = context;
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listFileFoldersForExport(
      actor,
      workspaceId,
      { limit: FILE_PAGE, after },
      scope,
    );
    return { items: [items], next };
  })) {
    await enterPlaces(placesOf(page));
    yield* page;
  }
}

async function* files(context: ExportContext) {
  const { actor, workspaceId, scope, enterPlaces, onFile } = context;
  for await (const page of allPages(async (after: string | null) => {
    const { items, next } = await listFilesForExport(
      actor,
      workspaceId,
      { limit: FILE_PAGE, after },
      scope,
    );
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
      onFile?.({ id: file.id, version: file.version });
      yield {
        ...file,
        versions: seesVersions ? new StreamedList(versions(file.id)) : null,
      };
    }
  }
}

/** One at a time, because each can have some megabytes. */
async function* templates({ actor, workspaceId, onFile }: ExportContext) {
  for await (const { parts, place, base, apps, ...template } of allPages(
    (after: string | null) => listTemplatesForExport(actor, workspaceId, after),
  )) {
    for (const { id, version } of template.files) onFile?.({ id, version });
    yield {
      ...template,
      place: place && { ...place, symbol: symbolJson(place.symbol) },
      base: base && { ...base, symbol: symbolJson(base.symbol) },
      apps: apps.map((app) => ({ ...app, symbol: symbolJson(app.symbol) })),
      entries: base
        ? new StreamedList(
            allPages((after: number | null) =>
              listTemplateEntriesForExport(actor, template.id, after),
            ),
          )
        : [],
      parts: new StreamedList(templateParts(parts)),
    };
  }
}

async function* templateParts(parts: ExportedPart[]) {
  for (const { symbol, ...part } of parts) {
    yield { ...rawContent(part), symbol: symbolJson(symbol) };
  }
}

const placesOf = (
  items: {
    projectId: string | null;
    teamspaceId: string | null;
    personalId?: string | null;
    baseId?: string | null;
  }[],
) => [
  ...new Set(
    items.map(
      ({ projectId, teamspaceId, personalId, baseId }) =>
        (projectId ?? teamspaceId ?? personalId ?? baseId)!,
    ),
  ),
];

/** Of the bases of the team that the actor sees, archived ones last. */
export async function* baseIds({
  actor,
  workspaceId,
}: Pick<ExportContext, "actor" | "workspaceId">) {
  for (const archived of [false, true]) {
    for await (const { id } of allPages((after: BasePageCursor | null) =>
      listBasesPage(actor, workspaceId, {
        ...{ archived, limit: PAGE, after },
        personalAreaId: null,
      }),
    )) {
      yield id;
    }
  }
}

/** The lists of the document in the order in which they are written, after its head and the bases. */
export function workspaceLists(context: ExportContext) {
  const named: Named = new Set();
  return {
    catalogs: Object.fromEntries(
      EXPORTED_CATALOGS.map((name) => [
        name,
        new StreamedList(catalog(context, name, named)),
      ]),
    ),
    // Behind the entries, which name their lists.
    entryLists: Object.fromEntries(
      LISTED_CATALOGS.map((name) => [
        name,
        new StreamedList(lists(context, name, named)),
      ]),
    ),
    fields: new StreamedList(fields(context, named)),
    projects: new StreamedList(projects(context, named)),
    teamspaces: new StreamedList(teamspaces(context)),
    tasks: new StreamedList(tasks(context, named)),
    pages: new StreamedList(pages(context, named)),
    boards: new StreamedList(boards(context)),
    fileFolders: new StreamedList(fileFolders(context)),
    files: new StreamedList(files(context)),
    // None works in a personal area, and no template lies in one.
    ...(context.scope !== "own" && {
      templates: new StreamedList(templates(context)),
      agents: new StreamedList(agents(context)),
      chatChannels: new StreamedList(chatList(context)),
    }),
  };
}

/**
 * The same for the own personal area with its projects, and the tasks of the team that these show, and the own direct
 * conversations.
 * Catalogs and fields come last and only as far as something before them names them.
 */
export function ownAreaLists(context: Omit<ExportContext, "scope">) {
  const own: ExportContext = { ...context, scope: "own" };
  const { catalogs, entryLists, fields, ...content } = workspaceLists(own);
  return {
    ...content,
    teamspaces: [],
    templates: [],
    agents: [],
    chatChannels: [],
    directMessages: new StreamedList(chatList(own)),
    taskReferences: new StreamedList(taskReferences(own)),
    catalogs,
    entryLists,
    fields,
  };
}
