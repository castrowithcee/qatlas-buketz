import { encode } from "@toon-format/toon";
import { z } from "zod";
import { MENTION_PREFIX } from "@/lib/notifications/rules";
import { ApiRefusal, type Api, type List } from "./api";
import { cursor, fitting, limit } from "./list";
import { columns, filled, id, task, type Named } from "./params";
import { defineTool, type Tool } from "./tool";
import { FIELD_VALUES, fieldValues, version } from "./write-tools";

/** The people to name, and what ties a task to others and to projects. */

type Person = Named & { role: string | null; external: boolean };
type Dependency = { shortId: string; title: string; statusCategory: string };
type Reader = Named & { role: string; external: boolean };
type Consequences = {
  newReaders: Reader[];
  losesAccess?: boolean;
  releasesAssignee: boolean;
  personalAndTeam: boolean;
  subtasks: number;
};
type Changed = {
  id?: string;
  shortId?: string;
  version?: number;
  projects?: Named[];
  subtree?: { affected: { shortId: string }[]; hidden: number };
  released?: unknown[];
};

const findPeople = defineTool({
  name: "find_people",
  title: "Find people of a workspace",
  effect: "read",
  needs: {},
  description: `Finds people of a workspace by name, for their account id: it is the assignee of a task, and a link [@Name](${MENTION_PREFIX}<id>) in a text mentions them. external marks a guest.`,
  input: z.strictObject({
    workspace: id("Id of the workspace, see list_places."),
    name: z.string().max(200).optional().meta({
      description: "Words of the name. Default: everybody.",
    }),
    limit,
    cursor,
  }),
  run: (api, { workspace, name, limit, cursor }) =>
    fitting(
      limit,
      (limit) =>
        api.read<List<Person>>("listPeople", {
          params: { workspaceId: workspace },
          query: { fields: "id,name,role,external", q: name, limit, cursor },
        }),
      ({ data }) =>
        data.length === 0
          ? "Nobody found."
          : encode({
              people: columns(
                data.map(({ id, name, role, external }) => ({
                  ...{ id, name, role, external },
                })),
              ),
            }),
    ),
});

const setTaskParent = defineTool({
  name: "set_task_parent",
  title: "Move a task below another one",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Makes a task a subtask of another one of the same workspace, or takes it out with parent null. Its own subtasks move along, projects stay. A new subtask: create_task with parent.",
  input: z.strictObject({
    task,
    version,
    parent: task.nullable().meta({
      description: "Id or short id of the new parent, null for none.",
    }),
  }),
  run: async (api, { task, ...body }) => {
    const changed = await api.read<Changed>("setTaskParent", {
      params: { taskId: task },
      body,
    });
    const { id, shortId, version } = changed;
    return { text: encode({ task: { id, shortId, version } }) };
  },
});

const setTaskDependency = defineTool({
  name: "set_task_dependency",
  title: "Make a task wait for another one",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Makes task wait for the task waitsFor (same workspace), or ends that with waits false. Returns what task still waits for. Versions stay.",
  input: z.strictObject({
    task,
    waitsFor: task,
    waits: z.boolean().default(true).meta({ description: "false ends it." }),
  }),
  run: async (api, { task, waitsFor, waits }) => {
    const { blocked, blockedBy, hiddenDependencies } = await api.read<{
      blocked: boolean;
      blockedBy: Dependency[];
      hiddenDependencies: { blockedBy: number };
    }>(waits ? "addDependency" : "removeDependency", {
      params: { taskId: task, blockerId: waitsFor },
    });
    return {
      text: encode(
        filled({
          blocked,
          waitsFor: blockedBy.map(({ shortId, title, statusCategory }) => ({
            ...{ shortId, title, statusCategory },
          })),
          hidden: hiddenDependencies.blockedBy || null,
        }),
      ),
    };
  },
});

const readers = (of: Reader[]) =>
  of.map(({ name, role, external }) => ({ name, role, external }));

/**
 * What the app asks a person to confirm before it changes the projects of a task. Null when the API refuses to tell:
 * the change is then refused the same way, or answers the repetition of one that has happened.
 */
async function preview(
  api: Api,
  name: "previewSharing" | "previewMove",
  params: Record<string, string>,
  query: Record<string, string | undefined>,
): Promise<Consequences | null> {
  try {
    return await api.read<Consequences>(name, { params, query });
  } catch (error) {
    if (!(error instanceof ApiRefusal) || error.status === 429) throw error;
    if (error.status >= 500) throw error;
    return null;
  }
}

const consequencesOf = (found: Consequences | null, removes: boolean) =>
  filled({
    nowSeenBy: found ? readers(found.newReaders) : [],
    noLongerSeenBy: removes
      ? "Whoever sees it only through the project it leaves."
      : found?.losesAccess
        ? "Members of the project it leaves who are in no other one of it."
        : null,
    assigneeRemoved: found?.releasesAssignee || null,
    personalAndTeam: found?.personalAndTeam
      ? "As long as a project of the team has it, only who has access to one of those sees it."
      : null,
    tasksBelowAlong: found?.subtasks || null,
  });

const setTaskProject = defineTool({
  name: "set_task_project",
  title: "Change the projects of a task",
  effect: "destructive",
  needs: { projects: "edit" },
  description:
    "Adds a task to a further project of its workspace, removes it from one (never the last), or moves it from project to the project to. If that changes who sees it, or removes the assignee, nothing changes and the answer says what would: repeat with confirmed true only once your user agrees.",
  input: z.strictObject({
    action: z.enum(["add", "remove", "move"]).meta({ description: "What." }),
    task,
    version,
    project: id("The project to add or remove, with move the one it leaves."),
    to: z.uuid().optional().meta({ description: "Only move: the new one." }),
    scope: z.enum(["subtree", "task"]).default("subtree").meta({
      description: "task: without the tasks below it.",
    }),
    customFields: fieldValues(
      `Only move, for fields that the new project requires. ${FIELD_VALUES}`,
    ),
    confirmed: z
      .boolean()
      .default(false)
      .meta({ description: "true once your user agreed." }),
  }),
  run: async (
    api,
    { action, task, version, project, to, scope, customFields, confirmed },
  ) => {
    if ((to !== undefined) !== (action === "move")) {
      throw new ApiRefusal(400, {
        code: "invalid_request",
        message: "to belongs to move alone.",
        next: "Send to with action move, and only then.",
      });
    }
    const params = { taskId: task, projectId: project };
    const found =
      action === "move"
        ? await preview(api, "previewMove", params, { to, scope })
        : await preview(api, "previewSharing", params, {
            change: action,
            scope,
          });
    const consequences = consequencesOf(found, action === "remove");
    const asks =
      found !== null &&
      (action === "remove" ||
        found.newReaders.length > 0 ||
        found.losesAccess ||
        found.releasesAssignee ||
        found.personalAndTeam);
    if (asks && !confirmed) {
      return {
        text: encode({ wouldChange: consequences }),
        hint: "Nothing was changed. Tell your user this, and only if they agree call again with confirmed true.",
      };
    }
    const changed =
      action === "add"
        ? await api.read<Changed>("addTaskToProject", {
            params,
            body: { version, scope },
          })
        : action === "remove"
          ? await api.read<Changed>("removeTaskFromProject", {
              params,
              query: { scope },
              ifMatch: version,
            })
          : await api.read<Changed>("moveTaskToProject", {
              params,
              body: { version, to, scope, customFields },
            });
    // Removing answers with the tasks below alone.
    const subtree = changed.subtree;
    const text = encode(
      filled({
        task: filled({
          id: changed.id,
          shortId: changed.shortId,
          version: changed.version,
          projects: changed.projects?.map(({ name }) => name).join(", "),
        }),
        tasksBelow: subtree?.affected.map(({ shortId }) => shortId).join(", "),
        hiddenTasksBelow: subtree?.hidden || null,
        ...consequences,
        tasksBelowAlong: null,
      }),
    );
    return {
      text,
      hint:
        action === "remove"
          ? "Read the task again for its new version."
          : undefined,
    };
  },
});

export const STRUCTURE_TOOLS: Tool[] = [
  findPeople,
  setTaskParent,
  setTaskDependency,
  setTaskProject,
];
