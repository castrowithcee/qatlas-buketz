import { encode } from "@toon-format/toon";
import { z } from "zod";
import { claimDurationSchema } from "@/lib/api/endpoints/agentenarbeit";
import { deadlineField, plannedField } from "@/lib/api/endpoints/aufgaben";
import { pageContentSchema } from "@/lib/api/endpoints/projektwissen";
import { valueField } from "@/lib/api/custom-fields";
import { baseEntryPath, pagePath, taskPath } from "@/lib/auth/routes";
import { PRIORITIES } from "@/lib/tasks/rules";
import { addressAfter } from "./address";
import type { Output } from "./answer";
import { ApiRefusal } from "./api";
import { filled, id, task, taskFilters, type Named, type Row } from "./params";
import { SAID } from "./schema";
import { defineTool, type Tool } from "./tool";

/**
 * The tools that change something, each by one change through the API. They answer with what is needed to go on, not
 * with the content.
 */

export const answer = (what: string, row: Row, fields: string[]): Output => ({
  text: encode({
    [what]: filled(
      Object.fromEntries(fields.map((name) => [name, row[name] ?? null])),
    ),
  }),
});
/** Counts that say nothing while they are 0. */
const unlessNone = (row: Row, name: string): Row => ({
  ...row,
  [name]: row[name] || null,
});

export const version = z.int().min(1).meta({
  description:
    "The version you read, so that what others changed meanwhile is not overwritten.",
});
const revisedText = (description: string, from: string) =>
  z
    .strictObject({
      text: z.string(),
      revision: z.int().min(0),
    })
    .optional()
    .meta({
      description: `${description} text is the whole new Markdown, revision the descriptionRevision that ${from} named for the text you changed. What others wrote since is kept and joined with yours.`,
    });

const day =
  'A day {"date": "2026-03-31"} or a point in time {"at": "2026-03-31T14:00:00Z", "timeZone": "Europe/Berlin"}, null for none.';
export const fieldValues = (description: string) =>
  z
    .record(z.uuid(), valueField)
    .optional()
    .meta({ description, ...SAID });

export const FIELD_VALUES =
  "Values of custom fields by field id, see describe_workspace: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids.";

const title = z.string().min(1);
/** What a task has beside its title and status. */
const taskContent = {
  type: z.uuid().nullable().optional().meta({
    description:
      "Id of a task type of the list of the task, see describe_workspace. null for none.",
  }),
  priority: z.enum(PRIORITIES).optional().meta({
    description: "How urgent it is.",
  }),
  milestone: z.boolean().optional().meta({
    description: "true marks the task as a milestone, false removes the mark.",
  }),
  labels: z.array(z.uuid()).max(100).optional().meta({
    description:
      "Ids of all labels of the task, see describe_workspace. They replace the present ones, an empty list removes all.",
  }),
  assignee: z.uuid().nullable().optional().meta({
    description:
      "Account id of a member who may edit the task, see find_people. null for nobody.",
  }),
  agent: z
    .union([z.literal("me"), z.uuid()])
    .nullable()
    .optional()
    .meta({
      description:
        "The agent that is to do the task. You can enter only yourself, as me, where there is none, and take only yourself out with null.",
    }),
  planned: plannedField
    .optional()
    .meta({ description: `When the work is planned. ${day}`, ...SAID }),
  deadline: deadlineField
    .optional()
    .meta({ description: `When it has to be done. ${day}`, ...SAID }),
  customFields: fieldValues(
    `${FIELD_VALUES} null empties a field, fields not named stay.`,
  ),
};
const taskAnswer = (row: Row) =>
  answer("task", unlessNone(row, "openSubtasks"), [
    "id",
    "shortId",
    "version",
    "descriptionRevision",
    "openSubtasks",
    "projects",
    "url",
  ]);

const createTask = defineTool({
  name: "create_task",
  title: "Create a task",
  effect: "write",
  needs: { projects: "edit" },
  description:
    "Creates a task in a project, or a subtask with parent. Returns its id, short id, version and url. Look for it with search first if it may exist already.",
  input: z.strictObject({
    project: id(
      "Id of the project, see list_places. Not with parent.",
    ).optional(),
    parent: task.optional().meta({
      description:
        "Makes it a subtask of this task, in the projects of that one.",
    }),
    title: title.meta({ description: "One line." }),
    description: z.string().optional().meta({ description: "Markdown." }),
    status: z.uuid().optional().meta({
      description:
        "Id of a status of the list of the project, see describe_workspace. Default: the first open one.",
    }),
    ...taskContent,
  }),
  run: async (api, { project, parent, ...body }) => {
    if ((project === undefined) === (parent === undefined)) {
      throw new ApiRefusal(400, {
        code: "invalid_request",
        message: "Exactly one of project and parent is needed.",
        next: "Send project for a task, parent for a subtask.",
      });
    }
    const created =
      parent === undefined
        ? await api.read("createTask", {
            params: { projectId: project! },
            body,
          })
        : await api.read("createSubtask", {
            params: { taskId: parent },
            body,
          });
    const id = created.id as string;
    const projects = (created.projects ?? []) as Named[];
    const url = await addressAfter(
      () =>
        api.read("readTask", {
          params: { taskId: id },
          query: { fields: "workspaceId" },
        }),
      (workspaceId) => taskPath(workspaceId, project ?? projects[0]!.id, id),
    );
    return taskAnswer({
      ...created,
      url,
      // A subtask goes where its parent is, which the caller did not say.
      projects: parent && projects.map(({ name }) => name).join(", "),
    });
  },
});

const updateTask = defineTool({
  name: "update_task",
  title: "Change a task",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Changes a task. Only what you send changes. Read it with get_task first. To finish a task set a status whose category is done, see describe_workspace; a discarded one has the category discarded. On a version_conflict read the task again, then change it with the new version and a new idempotencyKey.",
  input: z.strictObject({
    task,
    version,
    title: title.optional().meta({ description: "One line." }),
    description: revisedText("The new description.", "get_task"),
    status: z.uuid().optional().meta({
      description: "Id of a status of the task's list, see describe_workspace.",
    }),
    ...taskContent,
  }),
  run: async (api, { task, description, ...change }) => {
    const changed = await api.read("changeTask", {
      params: { taskId: task },
      body: {
        ...change,
        ...(description && {
          description: description.text,
          descriptionRevision: description.revision,
        }),
      },
    });
    // Its projects are nothing this tool changes.
    return taskAnswer({ ...changed, projects: null });
  },
});

const commentTask = defineTool({
  name: "comment_task",
  title: "Comment on a task",
  effect: "write",
  needs: { projects: "comment" },
  description:
    "Adds a comment to a task, such as what you did or what you ask. Others are notified.",
  input: z.strictObject({
    task,
    body: z.string().min(1).meta({ description: "Markdown, not empty." }),
  }),
  run: async (api, { task, body }) =>
    answer(
      "comment",
      await api.read("addComment", {
        params: { taskId: task },
        body: { body },
      }),
      ["id", "version"],
    ),
});

const claimTask = defineTool({
  name: "claim_task",
  title: "Claim a task to work on it",
  effect: "write",
  needs: { projects: "edit" },
  description:
    "Marks a task as worked on by you, so that no other agent takes it. With task: this one. Without task: the most urgent open one that nothing blocks and nobody has claimed, chosen among those the filters let through, in one step. The claim ends after minutes, so claim for as long as you need, and release_task when you stop early. Claiming changes neither status nor version of the task.",
  input: z.strictObject({
    task: task.optional().meta({
      description:
        "Id or short id of the task to claim. Without it the next one is chosen, only then filters count.",
    }),
    ...taskFilters,
    minutes: claimDurationSchema.shape.minutes,
  }),
  run: async (api, { task, minutes, ...filters }) => {
    if (task !== undefined) {
      if (Object.values(filters).some((filter) => filter !== undefined)) {
        throw new ApiRefusal(400, {
          code: "invalid_request",
          message: "task and filters exclude each other.",
          next: "Send either task or filters.",
        });
      }
      const params = { taskId: task };
      const found = await api.read("readTask", {
        params,
        query: { fields: "id,shortId,version" },
      });
      const { expiresAt } = await api.read("claimTask", {
        params,
        body: { minutes },
      });
      return answer("claimed", { ...found, expiresAt }, [
        "id",
        "shortId",
        "version",
        "expiresAt",
      ]);
    }
    const { task: next, instructions } = await api.read<{
      task: Row | null;
      instructions: Row[];
    }>("claimNextTask", {
      body: {
        minutes,
        project: filters.projects,
        type: filters.types,
        label: filters.labels,
        assignee: filters.assignees,
        agent: filters.agents,
        fields: "id,shortId,version",
      },
    });
    if (!next) return { text: "There is no task to work on." };
    return {
      ...answer("claimed", next, ["id", "shortId", "version"]),
      next: [
        "Read it with get_task.",
        ...(instructions.length > 0
          ? [
              "There are instructions for work on this task: read them with get_instructions and the ids of its projects, unless you have them.",
            ]
          : []),
      ].join(" "),
    };
  },
});

const releaseTask = defineTool({
  name: "release_task",
  title: "Release a claimed task",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Ends your claim of a task, when you have finished or will not go on. The task and its status stay.",
  input: z.strictObject({ task }),
  run: async (api, { task }) => {
    await api.readText("releaseClaim", { params: { taskId: task } });
    return { text: "The claim is released." };
  },
});

const PLACES = {
  project: ["createProjectPage", "projectId"],
  teamspace: ["createTeamspacePage", "teamspaceId"],
  personal: ["createPersonalPage", "personalId"],
} as const;

/** What of an answer to a change of a page tells what of the Markdown did not arrive as written. */
const written = (row: Row, fields: string[]) =>
  answer("page", unlessNone(row, "omittedNotes"), [
    ...fields,
    "notes",
    "omittedNotes",
    "merged",
  ]);

const createPage = defineTool({
  name: "create_page",
  title: "Create a page",
  effect: "write",
  needs: { projects: "edit", knowledge: "edit" },
  description:
    "Creates a page in a project, a teamspace or a personal area. Returns its id, version, revision and url. notes tell what of the Markdown the page does not hold as written.",
  input: z.strictObject({
    place: z
      .strictObject({
        kind: z.enum(["project", "teamspace", "personal"]),
        id: z.uuid(),
      })
      .meta({ description: "Where it goes, see list_places." }),
    title: title.meta({ description: "One line." }),
    labels: z.array(z.uuid()).max(100).optional().meta({
      description: "Ids of labels, see describe_workspace.",
    }),
    customFields: fieldValues(
      `${FIELD_VALUES} Only fields of the workspace and of the project the page goes to.`,
    ),
    content: z.string().optional().meta({
      description: "Markdown without the title. Default: empty.",
    }),
    parentId: z.uuid().optional().meta({
      description: "Makes it a subpage of this page of the same place.",
    }),
  }),
  run: async (api, { place, ...body }) => {
    const [operation, param] = PLACES[place.kind];
    const created = await api.read(operation, {
      params: { [param]: place.id },
      body,
    });
    const id = created.id as string;
    const url = await addressAfter(
      () =>
        api.read("readPage", {
          params: { pageId: id },
          query: { fields: "workspaceId" },
        }),
      (workspaceId) => pagePath(workspaceId, place, id),
    );
    return written({ ...created, url }, ["id", "version", "revision", "url"]);
  },
});

const updatePage = defineTool({
  name: "update_page",
  title: "Change the content of a page",
  effect: "destructive",
  needs: { projects: "edit", knowledge: "edit" },
  description:
    "Replaces the content of a page, or with section only that section. Read it with read_page first and change that Markdown. What others wrote since your revision is kept, merged names the blocks that hold both changes: read them again. On block_conflict or revision_expired nothing changed: read again, then change with the new revision and a new idempotencyKey. It cannot change the title, nor a page that is only shared with you.",
  input: z.strictObject({
    page: id("Id of the page."),
    revision: z.int().min(0).meta({
      description: "The revision that read_page named for the content.",
    }),
    content: z.string().meta({
      description:
        "The new Markdown without the title: of the whole page, or of the section including its heading. Empty removes it.",
    }),
    section: z.string().min(1).max(100).optional().meta({
      description:
        "Only this section with everything below it: an id from read_page, or start for what stands before the first heading.",
    }),
    allowLoss: pageContentSchema.shape.allow_loss.meta({
      description:
        "Only after content_would_be_lost, and only if it may get lost: the losses that the refusal named.",
    }),
  }),
  run: async (api, { page, section, allowLoss, ...body }) =>
    written(
      await api.read("replacePageContent", {
        params: { pageId: page },
        query: { section },
        body: { ...body, allow_loss: allowLoss },
      }),
      ["revision"],
    ),
});

const entryValues = (description: string) =>
  fieldValues(
    `${description} By field id, see describe_base: text, date as YYYY-MM-DD, option id or account id as string, number, boolean, or a list of option ids or of the ids of what is linked.`,
  );
const table = {
  base: id("Id of the base."),
  table: id("Id of the table."),
};

const createEntry = defineTool({
  name: "create_base_entry",
  title: "Create an entry of a table",
  effect: "write",
  needs: { bases: "edit" },
  description:
    "Creates an entry in a table of a base, behind all others. Call describe_base first for the ids of fields and options. Returns its id, version and url.",
  input: z.strictObject({
    ...table,
    values: entryValues("The values. A field not named gets its default."),
    description: z.string().optional().meta({ description: "Markdown." }),
  }),
  run: async (api, { base, table, ...body }) => {
    const created = await api.read("createEntry", {
      params: { baseId: base, tableId: table },
      body,
    });
    const id = created.id as string;
    const url = await addressAfter(
      () =>
        api.read("readEntry", {
          params: { baseId: base, tableId: table, entryId: id },
          query: { include: "workspaceId" },
        }),
      (workspaceId) => baseEntryPath(workspaceId, base, table, id),
    );
    return answer("entry", { ...created, url }, [
      "id",
      "version",
      "descriptionRevision",
      "url",
    ]);
  },
});

const updateEntry = defineTool({
  name: "update_base_entry",
  title: "Change an entry of a table",
  effect: "destructive",
  needs: { bases: "edit" },
  description:
    "Changes values or the description of an entry. Read it with query_base_entries first. On a version_conflict somebody changed the same field meanwhile: read the entry again, then change it with the new version and a new idempotencyKey.",
  input: z.strictObject({
    ...table,
    entry: id("Id of the entry."),
    version,
    values: entryValues(
      "New values. null empties a field, fields not named stay, a list of links replaces the present one.",
    ),
    description: revisedText(
      "The new description.",
      "query_base_entries with entry",
    ),
  }),
  run: async (api, { base, table, entry, description, ...change }) =>
    answer(
      "entry",
      await api.read("changeEntry", {
        params: { baseId: base, tableId: table, entryId: entry },
        body: {
          ...change,
          ...(description && {
            description: description.text,
            descriptionRevision: description.revision,
          }),
        },
      }),
      ["id", "version", "descriptionRevision"],
    ),
});

export const WRITE_TOOLS: Tool[] = [
  createTask,
  updateTask,
  commentTask,
  claimTask,
  releaseTask,
  createPage,
  updatePage,
  createEntry,
  updateEntry,
];
