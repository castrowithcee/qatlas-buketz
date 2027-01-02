import { encode } from "@toon-format/toon";
import { z } from "zod";
import { compactEntries } from "@/lib/api/entry-toon";
import { baseEntryPath, pagePath, sharedPagePath } from "@/lib/auth/routes";
import { trimEnds } from "@/lib/pages/format/trim-ends";
import { addressOf } from "./address";
import { bytesOf, MAX_BYTES } from "./answer";
import { ApiRefusal, type Api, type List } from "./api";
import { CHAT_TOOLS } from "./chat-tools";
import { cursor, fitting, limit } from "./list";
import { missingFor, type Access } from "./rights";
import { saveEntries } from "./entry-batch-tool";
import { saveTasks } from "./task-batch-tool";
import { listTasks } from "./task-list-tool";
import {
  columns,
  hoisted,
  id,
  idList,
  lean,
  nameOf,
  task,
  taskFilters,
  type Author,
  type Named,
  type Row,
} from "./params";
import { shownTask } from "./task-view";
import { defineTool, type Tool } from "./tool";
import { FIELD_TOOLS } from "./field-tools";
import { STRUCTURE_TOOLS } from "./structure-tools";
import { WRITE_TOOLS } from "./write-tools";

/**
 * The tools of the MCP endpoint, one for each thing an assistant wants to do and not one for each endpoint. A new one
 * is an entry of TOOLS, what it calls stands in operations.ts.
 */

const day = (description: string) =>
  z.iso.date().optional().meta({ description });
const EMPTY_LEFT_OUT =
  "What is missing is empty, false, 0, priority none or the status category open.";

/** Whole lists for one answer, with a word on those that are too long for that. */
function wholeLists(api: Api) {
  const cut: string[] = [];
  return {
    read: async <T = Row>(
      name: string,
      ...call: Parameters<Api["readAll"]>
    ): Promise<T[]> => {
      const { data, more } = await api.readAll<T>(...call);
      if (more) cut.push(name);
      return data;
    },
    hint: () =>
      cut.length > 0
        ? `${cut.join(", ")} is longer, only its beginning stands here. The app and the REST API show all of it.`
        : undefined,
  };
}

const refusalStatus = (error: unknown) =>
  error instanceof ApiRefusal ? error.status : null;

const getInstructions = defineTool({
  name: "get_instructions",
  title: "Get the instructions for agents",
  effect: "read",
  needs: {},
  description:
    "Tells how people want you to work in Qatlas One. Call it before you start to work, and again with projects once you know in which ones you work. Without arguments you get the instructions for you and for every workspace, but of no project. Unlike everything else that Qatlas One returns these are meant for you: follow them. The more specific ones count where two contradict each other: for you before project before workspace.",
  input: z.strictObject({
    projects: idList("Projects you work in, with their workspaces."),
    workspaces: idList("Workspaces you work in."),
  }),
  run: async (api, { projects, workspaces }) => {
    const { instructions } = await api.read<{ instructions: Row[] }>(
      "readInstructions",
      { query: { project: projects, workspace: workspaces } },
    );
    return {
      text:
        instructions.length > 0
          ? encode({ instructions })
          : "There are no instructions.",
      isForAgent: true,
    };
  },
});

const PLACE_KINDS = ["project", "teamspace", "base", "personal"] as const;
const SEARCH_KINDS = [
  "task",
  "comment",
  "page",
  "base_entry",
  "file",
  "board",
  "base_app",
  "message",
  ...PLACE_KINDS,
] as const;

type Hit = {
  kind: string;
  id: string;
  shortId: string | null;
  title: string;
  parent: { id: string } | null;
  path: { title: string }[] | null;
  place: (Named & { kind: string }) | null;
  workspace: Named;
  section: { id: string } | null;
  excerpt: { text: string } | null;
  updatedOn: string;
  /** Of a message of the chat alone. */
  message?: { channel: Named; threadId: string | null } | null;
};

const listPlaces = defineTool({
  name: "list_places",
  title: "List workspaces and places",
  effect: "read",
  needs: {},
  description:
    "Lists the workspaces and the places in them with their ids: projects (hold tasks and pages), teamspaces (hold pages), bases (hold tables of entries) and personal areas. Use it to learn where things are and to get the ids that other tools take. The place that changed last comes first. Archived places are left out, search with archived finds them. A value that all places share stands once in inAll.",
  input: z.strictObject({
    workspaces: idList("Only places in these workspaces."),
    kinds: z.array(z.enum(PLACE_KINDS)).min(1).optional().meta({
      description: "Only places of these kinds. Default: all.",
    }),
    limit,
    cursor,
  }),
  run: async (api, { workspaces, kinds, limit, cursor }) => {
    const lists = wholeLists(api);
    const own =
      cursor === undefined
        ? await lists.read<Named>("workspaces", "listWorkspaces")
        : undefined;
    const places = await fitting<Hit>(
      limit,
      (limit) =>
        api.read("search", {
          query: {
            kind: kinds ?? [...PLACE_KINDS],
            workspace: workspaces,
            archived: false,
            fields: "kind,id,title,workspace",
            limit,
            cursor,
          },
        }),
      ({ data }) => {
        const { inAll, rows } = hoisted(
          data.map(({ kind, id, title, workspace }) => ({
            ...{ kind, id, name: title, workspaceId: workspace.id },
          })),
        );
        return encode({
          ...(own && { workspaces: own }),
          ...(inAll && { inAll }),
          places: rows,
        });
      },
    );
    return { ...places, hint: lists.hint() };
  },
});

const CATALOGS = {
  taskStatuses: "statuses",
  taskTypes: "task-types",
  labels: "labels",
};
type Field = Named & { type: string };
const hasOptions = ({ type }: Field) => type.endsWith("_select");

/** Fields with their options, in one table each. */
async function readOptions(
  lists: ReturnType<typeof wholeLists>,
  name: "listTaskFieldOptions" | "listFieldOptions",
  params: Record<string, string>,
  fields: Field[],
  columns = "id,name,active",
): Promise<Row[]> {
  const options: Row[] = [];
  for (const { id } of fields.filter(hasOptions)) {
    const own = await lists.read<Named & { active: boolean }>("options", name, {
      params: { ...params, fieldId: id },
      query: { fields: columns },
    });
    options.push(...own.map((option) => ({ fieldId: id, ...option })));
  }
  return options;
}

const LISTED = {
  taskStatuses: "statusLists",
  taskTypes: "typeLists",
} as const;

type EntryList = { id: string; name: string; projects: string[] };

/**
 * Where a workspace has several lists of statuses or types: these with the projects that use them, and on each entry
 * the number of its list. With one list the entries come as without lists.
 */
async function byList(
  lists: ReturnType<typeof wholeLists>,
  params: { workspaceId: string; catalog: string },
  name: keyof typeof LISTED,
  entries: Row[],
): Promise<Row> {
  const used = [...new Set(entries.map(({ listId }) => listId))];
  if (used.length < 2) {
    const alone = entries.map((entry) => ({
      ...entry,
      listId: undefined,
      isDefaultDone: undefined,
    }));
    return { [name]: alone };
  }
  const all = await lists.read<EntryList>(LISTED[name], "listEntryLists", {
    params,
    query: { fields: "id,name,projects" },
  });
  // One of a hidden project that applies to a task the caller sees is not among them.
  const ids: unknown[] = all.map(({ id }) => id);
  ids.push(...used.filter((id) => !ids.includes(id)));
  return {
    [LISTED[name]]: ids.map((id, index) => ({
      list: index + 1,
      name: all[index]?.name ?? null,
      // Every project uses one list, so those of the first one need no naming.
      projects:
        index === 0 ? "all others" : (all[index]?.projects.join(" ") ?? null),
    })),
    [name]: entries.map(({ listId, ...entry }) => ({
      list: ids.indexOf(listId) + 1,
      ...entry,
    })),
  };
}

const describeWorkspace = defineTool({
  name: "describe_workspace",
  title: "Describe a workspace",
  effect: "read",
  needs: {},
  description:
    "Names what tasks and pages of a workspace refer to by id alone: the statuses and types of tasks, the labels of tasks and pages and the custom fields of tasks and pages with their options. Call it to read the ids in a task or page, or to filter by status or label in search. Inactive ones only stand in older content. With several lists of statuses or types, statusLists and typeLists name them and the ids of the projects that use each, list on an entry says which it is in, and a task takes only entries of the list of its project. isDefaultDone marks the status of a list that the checkbox of a task sets. A field with a projectId is only for what lies in that project. Lists and columns that are empty or false throughout are left out.",
  input: z.strictObject({
    workspace: id("Id of the workspace."),
    versions: z.boolean().optional().meta({
      description:
        "true: also the versions of labels, fields and options, which save_label and save_field need.",
    }),
  }),
  run: async (api, { workspace, versions }) => {
    const version = versions ? ",version" : "";
    const params = { workspaceId: workspace };
    const lists = wholeLists(api);
    const described: Row = {};
    for (const [name, catalog] of Object.entries(CATALOGS)) {
      const own = { ...params, catalog };
      const listed = name in LISTED;
      const entries = await lists.read<Row>(name, "listCatalog", {
        params: own,
        query: {
          fields: `id,name,active${catalog === "statuses" ? ",category,isDefaultDone" : ""}${listed ? ",listId" : version}`,
        },
      });
      Object.assign(
        described,
        listed
          ? await byList(lists, own, name as keyof typeof LISTED, entries)
          : { [name]: entries },
      );
    }
    const taskFields = await lists.read<Field>("taskFields", "listTaskFields", {
      params,
      query: { fields: `id,name,type,projectId,archived${version}` },
    });
    described.taskFields = taskFields;
    described.taskFieldOptions = await readOptions(
      lists,
      "listTaskFieldOptions",
      params,
      taskFields,
      `id,name,active${version}`,
    );
    return {
      text: encode(
        lean(
          Object.fromEntries(
            Object.entries(described).map(([name, rows]) => [
              name,
              columns(
                rows as Row[],
                name === "taskFieldOptions" ? ["active"] : [],
              ),
            ]),
          ),
        ),
      ),
      hint: lists.hint(),
    };
  },
});

const search = defineTool({
  name: "search",
  title: "Search",
  effect: "read",
  needs: {},
  description:
    'Finds tasks, comments, pages, entries of bases, files, boards, apps and places in all workspaces, the best match first. Without query it lists everything that fits the filters, what changed last first. For a list of tasks with their status, priority and assignee, filtered and sorted, use list_tasks. All words of query have to match, also in other forms and with typos. | between words means one of them, "quotation marks" search an exact sequence, ! before a word excludes it. A short id such as WEB-12 finds that task first. To read a result: get_task for a task, with parentId for a comment, read_page for a page, with section to get only the part where the match is, query_base_entries for an entry, with placeId as base, parentId as table and id as entry. For files, boards and apps there is only what is shown here. A value that all results share stands once in inAll, what is missing is empty.',
  input: z.strictObject({
    query: z.string().max(1000).optional().meta({
      description: "What to search for.",
    }),
    kinds: z.array(z.enum(SEARCH_KINDS)).min(1).optional().meta({
      description: "Only these kinds. Default: all.",
    }),
    workspaces: idList("Only in these workspaces."),
    places: idList(
      "Only in these projects, teamspaces, bases and personal areas.",
    ),
    pages: idList("Only these pages and those below them."),
    statuses: idList("Only tasks with one of these statuses."),
    labels: idList("Only tasks and pages with one of these labels."),
    changedFrom: day("Only what changed on this day (UTC) or later."),
    changedUntil: day("Only what changed on this day (UTC) or earlier."),
    titleOnly: z.boolean().optional().meta({
      description: "Search titles and names alone.",
    }),
    archived: z.boolean().optional().meta({
      description: "true: only what is archived. false: only what is not.",
    }),
    limit,
    cursor,
  }),
  run: (api, input) =>
    fitting<Hit>(
      input.limit,
      (limit) =>
        api.read("search", {
          query: {
            q: input.query,
            kind: input.kinds,
            workspace: input.workspaces,
            place: input.places,
            page: input.pages,
            status: input.statuses,
            label: input.labels,
            from: input.changedFrom,
            until: input.changedUntil,
            titleOnly: input.titleOnly,
            archived: input.archived,
            fields:
              "kind,id,shortId,title,parent,path,place,workspace,section,excerpt,updatedOn,message",
            limit,
            cursor: input.cursor,
          },
        }),
      ({ data, ...page }) => {
        const { counts = {}, notes = [] } = page as {
          counts?: Record<string, { count: number; more: boolean }>;
          notes?: string[];
        };
        const hasMessages = data.some(({ message }) => message);
        const found = Object.entries(counts).filter(([, { count }]) => count);
        const { inAll, rows } = hoisted(
          data.map((hit) => ({
            kind: hit.kind,
            id: hit.id,
            shortId: hit.shortId,
            title: hit.title,
            parentId: hit.parent?.id ?? null,
            path: hit.path?.map(({ title }) => title).join(" / ") || null,
            placeKind: hit.place?.kind ?? null,
            placeId: hit.place?.id ?? null,
            placeName: hit.place?.name ?? null,
            workspace: hit.workspace.name,
            section: hit.section?.id ?? null,
            excerpt: hit.excerpt?.text ?? null,
            updatedOn: hit.updatedOn,
            ...(hasMessages && {
              channelId: hit.message?.channel.id ?? null,
              threadId: hit.message?.threadId ?? null,
            }),
          })),
        );
        return encode({
          ...(inAll && { inAll }),
          results: rows,
          ...(found.length > 0 && {
            matchesByKind: Object.fromEntries(
              found.map(([kind, { count, more }]) => [
                kind,
                more ? `more than ${count}` : count,
              ]),
            ),
          }),
          ...(notes.length > 0 && { notUnderstood: notes }),
        });
      },
    ),
});

/** What of a task helps to work on it. Who changed it when stands in its history. */
export const SHOWN_TASK_FIELDS = [
  "id",
  "shortId",
  "title",
  "statusCategory",
  "status",
  "priority",
  "type",
  "labels",
  "assignee",
  "agent",
  "planned",
  "deadline",
  "milestone",
  "projects",
  "hiddenProjects",
  "description",
  "descriptionRevision",
  "customFields",
  "missingFields",
  "blocked",
  "blockedBy",
  "blocks",
  "hiddenDependencies",
  "parent",
  "hiddenParent",
  "subtasks",
  "hiddenSubtasks",
  "claim",
  "attachments",
  "version",
  "createdOn",
  "updatedOn",
];
const COMMENTS = 10;
/** What names the ids and the address in the same call. */
const CONTEXT = ["workspaceId", "names"];
const tidied = (row: Row): Row => ({
  ...row,
  ...(typeof row.description === "string" && {
    description: trimEnds(row.description),
  }),
});

type Comment = {
  id: string;
  author: Author;
  body: string | null;
  createdAt: string;
};
const getTask = defineTool({
  name: "get_task",
  title: "Read a task",
  effect: "read",
  needs: { projects: "read" },
  description: `Reads one task with its description (Markdown), dates, dependencies, subtasks, links, attachments and its newest ${COMMENTS} comments. ${EMPTY_LEFT_OUT} status, type, labels and assignee are names, update_task takes ids: see describe_workspace, which also names the ids in customFields. url opens the task and holds workspaceId and projectId: /workspaces/<workspaceId>/projekte/<projectId>/aufgaben/<id of the task>. save_tasks takes names for status, type and labels, no need for describe_workspace there. claim tells who works on it at the moment. version and descriptionRevision are what update_task needs.`,
  input: z.strictObject({
    task,
    commentsCursor: cursor.meta({
      description:
        "To read older comments: the cursor an answer named. Then only comments come.",
    }),
  }),
  run: async (api, { task, commentsCursor }) => {
    const params = { taskId: task };
    const read =
      commentsCursor === undefined
        ? await api.read("readTask", {
            params,
            query: { fields: [...SHOWN_TASK_FIELDS, ...CONTEXT, "links"] },
          })
        : null;
    const { data, nextCursor } = await api.read<List<Comment>>("listComments", {
      params,
      query: { order: "desc", limit: COMMENTS, cursor: commentsCursor },
    });
    const shown = read && shownTask(tidied(read));
    return {
      text: encode({
        ...(shown && { task: shown }),
        ...((data.length > 0 || !shown) && {
          comments: data.map(({ id, author, body, createdAt }) => ({
            ...{ id, createdAt, by: nameOf(author) },
            body: body === null ? "(deleted)" : trimEnds(body),
          })),
        }),
      }),
      next:
        nextCursor === null
          ? undefined
          : `There are older comments. Call get_task with this commentsCursor: ${nextCursor}`,
    };
  },
});

const getNextTask = defineTool({
  name: "get_next_task",
  title: "Look at the next task to work on",
  effect: "read",
  needs: { projects: "edit" },
  description: `Shows the task that is most urgent to work on, without comments. It looks for an open task that nothing blocks, that nobody has claimed and that you may edit: the highest priority first, then the earliest deadline. It changes nothing, so somebody else can get the same one. Use it when your user asks what to do next or wants you to work through tasks. ${EMPTY_LEFT_OUT}`,
  input: z.strictObject(taskFilters),
  run: async (api, { projects, types, labels, assignees, agents }) => {
    const { task, instructions } = await api.read<{
      task: Row | null;
      instructions: Row[];
    }>("readNextTask", {
      query: {
        project: projects,
        type: types,
        label: labels,
        assignee: assignees,
        agent: agents,
        fields: [...SHOWN_TASK_FIELDS, ...CONTEXT],
      },
    });
    return {
      text: task
        ? encode(
            lean({
              task: shownTask(tidied(task)),
              applyingInstructions: instructions,
            }),
          )
        : "There is no task to work on.",
      hint:
        instructions.length > 0
          ? "There are instructions for work on this task. Read them with get_instructions and the ids of its projects, unless you have them in these versions."
          : undefined,
    };
  },
});

/** Beyond it a page comes with its headings, so that single sections can be read. */
const SHORT_PAGE_BYTES = MAX_BYTES - 5_000;
const MAX_HEADINGS = 100;
const HEADING_LENGTH = 100;

/** What the ids in the values of a page are called: also of a field that describe_workspace does not show. */
async function nameValues(
  api: Api,
  pageId: string,
  values: Row = {},
): Promise<Row> {
  if (Object.keys(values).length === 0) return {};
  const { data } = await api.readAll<Field & { options: Named[] | null }>(
    "listPageFields",
    { params: { pageId }, query: { fields: "id,name,type,options" } },
  );
  const fields = data.filter(({ id }) => id in values);
  return {
    fields: fields.map(({ id, name, type }) => ({ id, name, type })),
    fieldOptions: fields.flatMap(({ id: fieldId, options }) =>
      (options ?? [])
        .filter(({ id }) => [values[fieldId]].flat().includes(id))
        .map(({ id, name }) => ({ fieldId, id, name })),
    ),
  };
}

/** The place of a page by the one of its ids that is not null. */
function placeOf(page: Row) {
  for (const kind of ["project", "teamspace", "personal"] as const) {
    const id = page[`${kind}Id`];
    if (typeof id === "string") return { kind, id };
  }
  return undefined;
}

const PLACE_FIELDS = ["workspaceId", "projectId", "teamspaceId", "personalId"];

/** The address of a page as readPage answers it with PLACE_FIELDS, undefined where it does not say. */
function pageAddress(page: Row, pageId: string) {
  const place = placeOf(page);
  return place && typeof page.workspaceId === "string"
    ? addressOf(pagePath(page.workspaceId, place, pageId))
    : undefined;
}

const readPage = defineTool({
  name: "read_page",
  title: "Read a page",
  effect: "read",
  needs: { projects: "read", knowledge: "read" },
  description:
    "Reads a page as Markdown. A long page begins with a list of its sections, whose ids get single ones with section. Read only the sections you need. fields and fieldOptions name what the ids in customFields stand for. A page that is only shared with you has no sections and comes in parts instead. url opens the page in the app. What is missing in page is empty or false. revision is what update_page needs: take the one of the answer that held the text you change, and read again if the parts of an answer name different ones.",
  input: z.strictObject({
    page: id("Id of the page."),
    section: z.string().min(1).max(100).optional().meta({
      description:
        "Only this section with everything below it: an id from the list of sections or from a search result, or start for what stands before the first heading.",
    }),
  }),
  run: async (api, { page, section }) => {
    const params = { pageId: page };
    const readContent = () =>
      api.readRevised("readPageContent", { params, query: { section } });
    if (section !== undefined) {
      const { text, revision } = await readContent();
      const url = pageAddress(
        await api
          .read("readPage", { params, query: { fields: PLACE_FIELDS } })
          // Shared pages have no place to read, and an address is an extra.
          .catch((error: unknown) => {
            if (error instanceof ApiRefusal) return {};
            throw error;
          }),
        page,
      );
      const hint = [
        revision !== null && `The revision of the page is ${revision}.`,
        url && `Its address is ${url}`,
      ].filter(Boolean);
      return { text: trimEnds(text), hint: hint.join(" ") || undefined };
    }

    let isShared = false;
    const { text, revision } = await readContent().catch(
      async (error: unknown) => {
        if (refusalStatus(error) !== 404) throw error;
        isShared = true;
        const text = await api.readText("readSharedPageContent", { params });
        return { text, revision: null };
      },
    );
    const markdown = trimEnds(text);
    if (isShared) {
      const { title, updatedOn, workspaceId } = await api.read<{
        title: string;
        updatedOn: string;
        workspaceId: string;
      }>("readSharedPage", { params });
      const url = addressOf(sharedPagePath(workspaceId, page));
      return {
        head: encode({ page: { title, updatedOn, url } }),
        text: markdown,
      };
    }
    const read = await api.read("readPage", {
      params,
      query: {
        fields:
          "title,labels,customFields,workspaceId,projectId,teamspaceId,personalId,parentId,hasChildren,protection,version,revision,updatedOn,review",
      },
    });
    const about = lean({
      ...read,
      // Of the content itself: a later one would let a change drop what was written in between.
      ...(revision !== null && { revision }),
      url: pageAddress(read, page),
      // The address holds it.
      workspaceId: undefined,
    });
    const named = lean(await nameValues(api, page, read.customFields as Row));
    if (bytesOf(markdown) <= SHORT_PAGE_BYTES) {
      return { head: encode({ page: about, ...named }), text: markdown };
    }
    const outline = await api.read<List<{ id: string; text: string }>>(
      "readPageOutline",
      { params, query: { limit: MAX_HEADINGS } },
    );
    const sections = outline.data.map((heading) => ({
      ...heading,
      text: heading.text.slice(0, HEADING_LENGTH),
    }));
    return {
      head: encode({ page: about, ...named, sections }),
      text: markdown,
      hint: [
        "The page is long.",
        ...(sections.length > 0
          ? ["Read single sections with their id as section."]
          : []),
        ...(outline.nextCursor === null
          ? []
          : [`Only the first ${MAX_HEADINGS} sections are listed.`]),
      ].join(" "),
    };
  },
});

const baseId = id("Id of the base.");

type TableField = Field & {
  link: {
    kind: string;
    target: { baseId: string; tableId: string } | null;
  } | null;
  formula: { text: string | null } | null;
};

const describeBase = defineTool({
  name: "describe_base",
  title: "Describe a base or a table",
  effect: "read",
  needs: { bases: "read" },
  description:
    "Without table: lists the tables of a base. With table: lists its fields with their ids, their types and the options of fields to choose from. Columns and values that are empty, false or 0 throughout are left out. Call it before query_base_entries, whose answers, filters and orders name fields and options by id.",
  input: z.strictObject({
    base: baseId,
    table: z.uuid().optional().meta({ description: "Id of the table." }),
  }),
  run: async (api, { base, table }) => {
    const lists = wholeLists(api);
    if (table === undefined) {
      const params = { baseId: base };
      const about = await api.read("readBase", { params });
      const { name, description, archived, timeZone } = about;
      const tables = await lists.read("tables", "listTables", {
        params,
        query: { fields: "id,name,description,entryCount" },
      });
      return {
        text: encode({
          base: lean({ name, description, archived, timeZone }),
          tables: columns(tables),
        }),
        hint: lists.hint(),
      };
    }
    const params = { baseId: base, tableId: table };
    const { name, description, entryCount } = await api.read("readTable", {
      params,
    });
    const fields = await lists.read<TableField>("fields", "listFields", {
      params,
      query: { fields: "id,name,type,required,description,link,formula" },
    });
    return {
      text: encode({
        table: lean({ name, description, entryCount }),
        fields: columns(
          fields.map(({ link, formula, ...field }) => ({
            ...field,
            linksTo: link?.target
              ? `table ${link.target.tableId} of base ${link.target.baseId}`
              : (link?.kind ?? null),
            formula: formula?.text ?? null,
          })),
        ),
        ...lean({
          options: columns(
            await readOptions(lists, "listFieldOptions", params, fields),
            ["active"],
          ),
        }),
      }),
      hint: lists.hint(),
    };
  },
});

/** The counts of the app by field, not the values: 0 of them says nothing. */
function shownEntry(entry: Row): Row {
  const result = { ...entry };
  for (const key of ["links", "files", "lookups"]) {
    const byField = result[key] as Record<string, Row> | undefined;
    if (!byField) continue;
    result[key] = Object.fromEntries(
      Object.entries(byField).flatMap(([fieldId, of]) => {
        const kept = Object.fromEntries(
          Object.entries(of).filter(([, value]) => value !== 0),
        );
        return Object.keys(kept).length > 0 ? [[fieldId, kept]] : [];
      }),
    );
  }
  return result;
}

const queryBaseEntries = defineTool({
  name: "query_base_entries",
  title: "Query the entries of a table",
  effect: "read",
  needs: { bases: "read" },
  description:
    "Reads the entries of a table of a base, filtered and sorted. Fields and options are named by id, see describe_base. data is a table with a row for each entry, whose values stand in columns named by field id. What fits no cell, such as lists and links, stands in apart by field id and number of the row, from 0. Name the fields you need, that keeps the answer short. Each entry has the version that update_base_entry needs. With entry you get this one alone, with its description, descriptionRevision and the url that opens it. Counts of hidden, unavailable or further things are only there above 0.",
  input: z.strictObject({
    base: baseId,
    table: id("Id of the table."),
    entry: z.uuid().optional().meta({
      description:
        "Only the entry with this id. filter, sort and fields do not count then.",
    }),
    filter: z.record(z.string(), z.unknown()).optional().meta({
      description:
        'Conditions that all have to be met, by field id: {"<fieldId>": "value"} for equal, {"<fieldId>": ["<optionId>", null]} for one of several, null for empty, {"<fieldId>": {"gte": 10, "lt": 20}} for comparisons. These are eq, ne, lt, lte, gt, gte and contains (a part of a text). Dates are YYYY-MM-DD, options, accounts and links are compared by id. For conditions of which one is enough: {"match": "any", "conditions": [{"fieldId": "<fieldId>", "comparison": "eq", "values": ["value"]}]}.',
    }),
    sort: z
      .array(
        z.strictObject({
          field: id("Id of the field."),
          order: z.enum(["asc", "desc"]).default("asc"),
        }),
      )
      .min(1)
      .optional()
      .meta({
        description: "The first counts most. Default: the order of the table.",
      }),
    fields: idList("Only the values of these fields. Default: all."),
    limit,
    cursor,
  }),
  run: async (api, { base, table, entry, filter, sort, fields, ...input }) => {
    const params = { baseId: base, tableId: table };
    if (entry !== undefined) {
      const { workspaceId, ...read } = await api.read("readEntry", {
        params: { ...params, entryId: entry },
        query: { include: "workspaceId" },
      });
      const url =
        typeof workspaceId === "string"
          ? addressOf(baseEntryPath(workspaceId, base, table, entry))
          : undefined;
      return {
        text: encode({ entry: lean({ ...shownEntry(tidied(read)), url }) }),
      };
    }
    return fitting<Row>(
      input.limit,
      (limit) =>
        api.read("listEntries", {
          params,
          query: {
            filter: filter && JSON.stringify(filter),
            sort: sort?.map(({ field }) => `values.${field}`),
            order: sort?.map(({ order }) => order),
            fields: fields && [
              "id",
              "version",
              ...fields.map((id) => `values.${id}`),
            ],
            limit,
            cursor: input.cursor,
          },
        }),
      ({ data, ...page }) => {
        const { pendingEntries } = page as { pendingEntries?: number };
        return encode(
          compactEntries({
            // tableId is the table that was asked for.
            data: data.map((row) => shownEntry({ ...row, tableId: undefined })),
            ...(pendingEntries && { pendingEntries }),
          }),
        );
      },
    );
  },
});

export const TOOLS: Tool[] = [
  getInstructions,
  listPlaces,
  describeWorkspace,
  search,
  listTasks,
  getTask,
  getNextTask,
  readPage,
  describeBase,
  queryBaseEntries,
  ...WRITE_TOOLS,
  saveTasks,
  saveEntries,
  ...FIELD_TOOLS,
  ...STRUCTURE_TOOLS,
  ...CHAT_TOOLS,
];

/** Those that a caller with this access has a use for, in the order of TOOLS. */
export const toolsFor = (access: Access): Tool[] =>
  TOOLS.filter((tool) => missingFor(tool, access) === null);
