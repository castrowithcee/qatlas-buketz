import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { inspectedFileContentPath, inspectionPath } from "@/lib/auth/routes";
import { getBoard, openBoard } from "@/lib/boards";
import type { Color } from "@/lib/catalogs/rules";
import { BoardStateError, renderSvg } from "@/lib/boards/format";
import { withActingAccount } from "@/lib/db";
import {
  getProjectFields,
  listProjectFieldAccounts,
  type ProjectFieldWithOptions,
} from "@/lib/fields";
import {
  getDownload,
  getFileDetails,
  getTextPreview,
  listFileEntries,
  selectFileStates,
  type DownloadableFile,
  type FileDetails,
  type FileEntryCursor,
  type FileEntryPage,
  type FileState,
  type TextPreview,
} from "@/lib/files";
import { findMentions } from "@/lib/notifications/mentions";
import {
  getPage,
  getPageView,
  toPageBody,
  type PageBody,
  type PageView,
} from "@/lib/pages";
import {
  openPage,
  renderPage,
  type RenderInput,
  type Target,
} from "@/lib/pages/collab";
import { keyOf } from "@/lib/pages/collab/targets";
import { selectRevision } from "@/lib/pages/content-sql";
import { selectTitles } from "@/lib/pages/content-titles";
import { getProject, type Project, type ProjectLead } from "@/lib/projects";
import type { PageSymbol } from "@/lib/symbols/rules";
import {
  getTaskView,
  listComments,
  listTasksPage,
  type ListCommentsResult,
  type Task,
  type TaskCursor,
} from "@/lib/tasks";
import { personSql } from "@/lib/tasks/sql";
import { withInspection, type InspectedObject } from "./access";
import { selectAreasOf, selectOwnInspection } from "./objects";

/**
 * What whoever inspects reads, each object with an entry of its own in the log. All of it is what
 * somebody sees who may only view there. Of anything else an object leads to it tells the title at
 * most. Null whenever the inspection is not open, not that of the actor, or has no such object.
 *
 * Reading writes to the log, so nothing may load these ahead of time, such as a link that prefetches.
 */

export async function read<T>(
  actor: Actor,
  inspectionId: string,
  object: InspectedObject,
  fn: (client: PoolClient) => Promise<T | null>,
): Promise<T | null> {
  const result = await withInspection(actor, inspectionId, object, fn);
  return result.status === "open" ? result.value : null;
}

/** The area itself, a project or a base in it. */
export type InspectedPlace = { kind: "area" | "project" | "base"; id: string };

export type InspectedContents = {
  /** In the order of their tree level. */
  pages: { id: string; parentId: string | null; title: string }[];
  /** By name. */
  boards: { id: string; name: string }[];
};

async function selectContents(
  client: PoolClient,
  placeId: string,
): Promise<InspectedContents> {
  const { rows } = await client.query<InspectedContents>(
    `SELECT COALESCE((SELECT json_agg(json_build_object('id', p.id, 'parentId', p.parent_id, 'title', p.title)
                                      ORDER BY p.position, p.id)
                        FROM page p WHERE p.place_id = $1), '[]') AS pages,
            COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY b.name_key, b.id)
                        FROM board b WHERE b.place_id = $1), '[]') AS boards`,
    [placeId],
  );
  return rows[0]!;
}

export type InspectedArea = InspectedContents & {
  id: string;
  workspaceId: string;
  member: { id: string; name: string } | null;
  /** The projects in the area, by name. */
  projects: { id: string; name: string }[];
  /** Likewise. */
  bases: { id: string; name: string }[];
};

/** What lies in the area itself, and its projects and bases. Its files come from listInspectedFiles. */
export async function getInspectedArea(
  actor: Actor,
  inspectionId: string,
): Promise<InspectedArea | null> {
  const found = await withActingAccount(actor, (client) =>
    selectOwnInspection(client, inspectionId),
  );
  if (!found) return null;
  const { areaId } = found;
  const object = { kind: "area" as const, id: areaId };
  return read(actor, inspectionId, object, async (client) => {
    const { rows } = await client.query<
      Omit<InspectedArea, keyof InspectedContents>
    >(
      `SELECT pe.id, pe.workspace_id AS "workspaceId", ${personSql("pe.owner_id")} AS member,
              COALESCE((SELECT json_agg(json_build_object('id', p.id, 'name', p.name) ORDER BY lower(p.name), p.id)
                          FROM project p JOIN place pl ON pl.id = p.id WHERE pl.area_id = pe.id), '[]') AS projects,
              COALESCE((SELECT json_agg(json_build_object('id', b.id, 'name', b.name) ORDER BY lower(b.name), b.id)
                          FROM base b JOIN place pl ON pl.id = b.id WHERE pl.area_id = pe.id), '[]') AS bases
         FROM personal pe WHERE pe.id = $1`,
      [areaId],
    );
    const contents = await selectContents(client, areaId);
    return rows[0] ? { ...rows[0], ...contents } : null;
  });
}

/** Folders and files of the area or of a project or base in it, one level at a time. */
export function listInspectedFiles(
  actor: Actor,
  inspectionId: string,
  place: InspectedPlace,
  input: {
    folderId?: string | null;
    limit: number;
    after: FileEntryCursor | null;
  },
): Promise<FileEntryPage | null> {
  return read(actor, inspectionId, place, async (client) => {
    const found = await selectOwnInspection(client, inspectionId);
    const at = { ...input, placeIds: [place.id] };
    return found && listFileEntries(actor, found.workspaceId, at);
  });
}

export type InspectedProject = InspectedContents & {
  project: Pick<
    Project,
    | "id"
    | "name"
    | "archived"
    | "statusId"
    | "lead"
    | "startDate"
    | "targetDate"
    | "color"
    | "description"
    | "webLinks"
    | "customFields"
  >;
  /** Those of the project itself, for customFields. */
  fields: ProjectFieldWithOptions[];
  /** Whom customFields name. */
  people: ProjectLead[];
};

export function getInspectedProject(
  actor: Actor,
  inspectionId: string,
  projectId: string,
): Promise<InspectedProject | null> {
  const object = { kind: "project" as const, id: projectId };
  return read(actor, inspectionId, object, async (client) => {
    const project = await getProject(actor, projectId);
    if (!project) return null;
    const { id, name, archived, statusId, lead, startDate, targetDate } =
      project;
    const { color, description, webLinks, customFields } = project;
    return {
      project: {
        ...{ id, name, archived, statusId, lead, startDate, targetDate },
        ...{ color, description, webLinks, customFields },
      },
      fields: await getProjectFields(actor, projectId, "project"),
      people: await listProjectFieldAccounts(actor, projectId),
      ...(await selectContents(client, projectId)),
    };
  });
}

const LISTED = [
  "id",
  "title",
  "status",
  "statusCategory",
  "priority",
  "milestone",
  "planned",
  "deadline",
] as const;
export type InspectedTaskEntry = Pick<Task, (typeof LISTED)[number]> & {
  statusName: string;
  statusColor: Color;
  assignee: { id: string; name: string } | null;
};
export type InspectedTasks = {
  items: InspectedTaskEntry[];
  /** Where the next page starts; null on the last page. */
  next: TaskCursor | null;
};

/**
 * The tasks of a project in the area, in its order. Those of the team that it only shows are left
 * out, so a page may have fewer than limit and still be followed by another one.
 */
export function listInspectedTasks(
  actor: Actor,
  inspectionId: string,
  projectId: string,
  input: { limit: number; after: TaskCursor | null },
): Promise<InspectedTasks | null> {
  const object = { kind: "project" as const, id: projectId };
  return read(actor, inspectionId, object, async (client) => {
    const page = await listTasksPage(actor, projectId, {
      ...input,
      filter: {},
      sort: "position",
      descending: false,
      fields: LISTED,
    });
    if (page.status !== "ok") return null;
    const { rows } = await client.query<
      Pick<InspectedTaskEntry, "id" | "statusName" | "statusColor" | "assignee">
    >(
      `SELECT t.id, s.name AS "statusName", s.color AS "statusColor",
              ${personSql("t.assignee_id")} AS assignee
         FROM task_project tp JOIN task t ON t.id = tp.task_id JOIN task_status s ON s.id = t.status_id
        WHERE tp.project_id = $1 AND tp.grants AND tp.task_id = ANY ($2::uuid[])`,
      [projectId, page.items.map(({ id }) => id)],
    );
    const own = new Map(rows.map((row) => [row.id, row]));
    return {
      items: page.items.flatMap((task) => {
        const more = own.get(task.id!);
        return more ? [{ ...task, ...more } as InspectedTaskEntry] : [];
      }),
      next: page.next,
    };
  });
}

type Named = { id: string; title: string };
type Related = "blockedBy" | "blocks" | "subtasks";
export type InspectedTask = {
  /** In which project of the area it lies. */
  projectId: string;
  task: Omit<Task, "parent" | Related> &
    Record<Related, Named[]> & { parent: Named | null };
  /** Whom the task, its fields and its description name. */
  people: ProjectLead[];
  /** Of the tasks of the project, for customFields. */
  fields: ProjectFieldWithOptions[];
};

/** The project of the area that the task lies in. */
async function selectProjectOf(
  client: PoolClient,
  inspectionId: string,
  taskId: string,
): Promise<string | null> {
  const { rows } = await client.query<{ projectId: string }>(
    `SELECT tp.project_id AS "projectId"
       FROM task_project tp JOIN place pl ON pl.id = tp.project_id
       JOIN inspection i ON i.area_id = pl.area_id
      WHERE i.id = $1 AND tp.task_id = $2 AND tp.grants
      ORDER BY tp.project_id LIMIT 1`,
    [inspectionId, taskId],
  );
  return rows[0]?.projectId ?? null;
}

/** Whom these texts mention, as far as they see the project. Any other mention is plain text. */
async function selectMentioned(
  client: PoolClient,
  projectId: string,
  texts: (string | null)[],
): Promise<ProjectLead[]> {
  const ids = texts.flatMap((text) => (text ? findMentions(text) : []));
  if (ids.length === 0) return [];
  const { rows } = await client.query<ProjectLead>(
    `SELECT u.id, u.name FROM auth_user u
      WHERE u.id = ANY ($2::uuid[]) AND u.id IN (SELECT app.accounts_with_permission($1, 'project.view'))`,
    [projectId, ids],
  );
  return rows;
}

/** Its attachments are only named, their contents come from inspectedFileContentPath. */
export function getInspectedTask(
  actor: Actor,
  inspectionId: string,
  taskId: string,
): Promise<InspectedTask | null> {
  const object = { kind: "task" as const, id: taskId };
  return read(actor, inspectionId, object, async (client) => {
    const projectId = await selectProjectOf(client, inspectionId, taskId);
    if (!projectId) return null;
    const view = await getTaskView(actor, projectId, taskId);
    if (!view?.task) return null;
    const { task, hiddenFields } = view;
    const mentioned = await selectMentioned(client, projectId, [
      task.description,
    ]);
    const named = ({ id, title }: Named): Named => ({ id, title });
    const fields = await getProjectFields(actor, projectId, "task");
    return {
      projectId,
      task: {
        ...task,
        parent: task.parent && named(task.parent),
        blockedBy: task.blockedBy.map(named),
        blocks: task.blocks.map(named),
        subtasks: task.subtasks.map(named),
      },
      people: [
        ...new Map(
          [...view.people, ...mentioned].map(({ id, name }) => [
            id,
            { id, name },
          ]),
        ).values(),
      ],
      fields: fields.filter(({ fieldId }) => !hiddenFields.includes(fieldId)),
    };
  });
}

/** With the names of those whom the comments mention, by the id of the account. */
export type InspectedComments = Extract<
  ListCommentsResult,
  { items: unknown }
> & {
  mentions: Record<string, string>;
};

export function listInspectedComments(
  actor: Actor,
  inspectionId: string,
  taskId: string,
  input: Parameters<typeof listComments>[2],
): Promise<InspectedComments | null> {
  const object = { kind: "task" as const, id: taskId };
  return read(actor, inspectionId, object, async (client) => {
    const projectId = await selectProjectOf(client, inspectionId, taskId);
    const page = await listComments(actor, taskId, input);
    if (!projectId || page.status !== "ok") return null;
    const bodies = page.items.map(({ body }) => body);
    const people = await selectMentioned(client, projectId, bodies);
    return {
      ...page,
      mentions: Object.fromEntries(people.map(({ id, name }) => [id, name])),
    };
  });
}

/** Images of symbols have no address for whoever inspects. */
const withoutImage = (symbol: PageSymbol | null) =>
  symbol?.imageId ? null : symbol;

export type InspectedPage = {
  /** Without the number of the version and the like, there is nothing to change. */
  page: Pick<
    PageView,
    | "id"
    | "title"
    | "typeName"
    | "symbol"
    | "ancestors"
    | "hasChildren"
    | "lastChange"
  >;
  place: InspectedPlace;
  /** Images and files in it load from inspectedFileContentPath. */
  body: PageBody;
};

/** The page as HTML, never the document that others edit. Linked addresses come without their preview. */
export async function getInspectedPage(
  actor: Actor,
  inspectionId: string,
  pageId: string,
  timeZone?: string,
): Promise<InspectedPage | null> {
  const object = { kind: "page" as const, id: pageId };
  const stored = await read(actor, inspectionId, object, async (client) => {
    const found = await selectOwnInspection(client, inspectionId);
    const at = await getPage(actor, pageId, ["projectId", "personalId"]);
    const revision = await selectRevision(client, pageId);
    if (!found || !at || !revision) return null;
    const place = at.projectId
      ? { kind: "project" as const, id: at.projectId }
      : { kind: "personal" as const, id: at.personalId! };
    const view = await getPageView(actor, place, pageId, timeZone);
    return view && { ...found, place, view, revision };
  });
  if (!stored) return null;
  const { place, view, revision } = stored;
  const { id, title, typeName, hasChildren, lastChange } = view;

  // No connection is held while the page is converted. The second read has the entry of the first.
  const render = async () => {
    const opened = revision.source && (await openPage(revision.source));
    if (!opened?.ok) throw new Error("The stored page cannot be read");
    const { page, targets } = opened;
    const own = await read(actor, inspectionId, object, (client) =>
      selectOwn(client, { ...stored, inspectionId }, targets),
    );
    if (!own) return null;
    const known = new Set(own.titles.map(keyOf));
    const others = await withActingAccount(actor, (client) =>
      selectNamed(
        client,
        place.id,
        targets.filter((target) => !known.has(keyOf(target))),
      ),
    );
    const rendered = await renderPage({
      page,
      as: "html",
      embedded: true,
      titles: [...own.titles, ...others.titles],
      scans: [...own.scans, ...others.scans],
    });
    if (!rendered.ok) throw new Error("The stored page is not valid");
    return { body: rendered.text, headings: rendered.headings };
  };
  const body = await toPageBody(render());
  return (
    body && {
      page: {
        ...{ id, title, typeName, hasChildren, lastChange },
        symbol: withoutImage(view.symbol),
        ancestors: view.ancestors.map(({ symbol, ...above }) => ({
          ...above,
          symbol: withoutImage(symbol),
        })),
      },
      place: {
        kind: place.kind === "project" ? "project" : "area",
        id: place.id,
      },
      body,
    }
  );
}

type NamedTargets = { titles: RenderInput["titles"]; scans: FileState[] };

/** Those of the targets that the actor sees in the transaction. */
async function selectNamed(
  client: PoolClient,
  placeId: string,
  targets: Target[],
): Promise<NamedTargets> {
  const files = targets.flatMap(({ kind, id }) => (kind === "file" ? id : []));
  return {
    titles: await selectTitles(client, placeId, targets),
    scans: await selectFileStates(client, files),
  };
}

/**
 * Of what the page points to the titles of what lies in the area, with addresses that note what is
 * opened, and the accounts. All else is for the rights that the actor has without the inspection.
 */
async function selectOwn(
  client: PoolClient,
  at: Pick<InspectedArea, "workspaceId"> & {
    areaId: string;
    inspectionId: string;
    place: { id: string };
  },
  targets: Target[],
): Promise<NamedTargets> {
  const { areaId, workspaceId, inspectionId, place } = at;
  const areas = await selectAreasOf(client, targets);
  const own = targets.filter(
    ({ kind, id }) =>
      kind === "account" || areas.get(id.toLowerCase()) === areaId,
  );
  const { titles, scans } = await selectNamed(client, place.id, own);
  return {
    titles: titles.map(({ kind, id, title, symbol }) => {
      const shown = withoutImage(symbol ?? null);
      return {
        ...{ kind, id, title },
        ...(shown && { symbol: shown }),
        ...(kind === "file" && {
          content: inspectedFileContentPath(inspectionId, id),
        }),
        // Without the picture of a board: only opening it is noted.
        ...((kind === "page" ||
          kind === "task" ||
          kind === "project" ||
          kind === "board") && {
          href: inspectionPath(workspaceId, inspectionId, { kind, id }),
        }),
      };
    }),
    scans,
  };
}

export type InspectedBoard = {
  id: string;
  name: string;
  /** Calendar date of the last change of the board itself in UTC. */
  updatedOn: string;
  /**
   * The board as an SVG image. Nothing in it runs, its texts and links come from others, and its images
   * load from inspectedFileContentPath, so only when it stands in the document. Null when what is
   * stored cannot be read, which is no empty board.
   */
  svg: string | null;
};

export async function getInspectedBoard(
  actor: Actor,
  inspectionId: string,
  boardId: string,
): Promise<InspectedBoard | null> {
  const object = { kind: "board" as const, id: boardId };
  const found = await read(actor, inspectionId, object, async () => {
    const fields = ["id", "name", "updatedOn"] as const;
    const board = await getBoard(actor, boardId, fields);
    const content = await openBoard(actor, boardId).catch((error) => {
      if (error instanceof BoardStateError) return null;
      throw error;
    });
    return board && { board, content };
  });
  if (!found) return null;
  const { board, content } = found;
  return {
    ...(board as Omit<InspectedBoard, "svg">),
    svg:
      content &&
      renderSvg(content.elements, {
        background: content.look.background,
        imageUrl: (fileId) => inspectedFileContentPath(inspectionId, fileId),
      }),
  };
}

export type InspectedFile = {
  file: FileDetails;
  /** Null for a file that is no text. */
  preview: TextPreview | null;
};

/** A file as its page shows it. */
export function getInspectedFile(
  actor: Actor,
  inspectionId: string,
  fileId: string,
): Promise<InspectedFile | null> {
  const object = { kind: "file" as const, id: fileId };
  return read(actor, inspectionId, object, async (client) => {
    const found = await selectOwnInspection(client, inspectionId);
    const file =
      found && (await getFileDetails(actor, found.workspaceId, fileId));
    return file && { file, preview: await getTextPreview(actor, fileId) };
  });
}

/** The released version of a file, for inspectedFileContentPath. */
export function openInspectedFile(
  actor: Actor,
  inspectionId: string,
  fileId: string,
): Promise<DownloadableFile | null> {
  const object = { kind: "file" as const, id: fileId };
  return read(actor, inspectionId, object, async () => {
    const download = await getDownload(actor, fileId);
    return download.status === "ok" ? download.file : null;
  });
}
