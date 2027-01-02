import type { Endpoint } from "@/lib/api/contract";
import type { ApiRoute } from "@/lib/api/route";

/**
 * Everything of /api/v1 that a tool may call. A tool names one of these, never a path, so nothing that a caller
 * sends chooses the endpoint.
 */

export type Operation = {
  method: Endpoint["method"];
  /** As in the contract of the endpoint, with parameters in braces. */
  path: string;
  load: () => Promise<ApiRoute>;
};

type Handlers = Record<"GET", ApiRoute>;
const get = (path: string, load: () => Promise<Handlers>): Operation => ({
  method: "GET",
  path,
  load: async () => (await load()).GET,
});

const change = <M extends Exclude<Endpoint["method"], "GET">>(
  method: M,
  path: string,
  load: () => Promise<Record<M, ApiRoute>>,
): Operation => ({
  method,
  path,
  load: async () => (await load())[method],
});

const WORKSPACE = "/api/v1/workspaces/{workspaceId}";
const TASK = "/api/v1/tasks/{taskId}";
const PLACED = `${TASK}/projects/{projectId}`;
const PAGE = "/api/v1/pages/{pageId}";
const SHARED_PAGE = "/api/v1/shared-pages/{pageId}";
const BASE = "/api/v1/bases/{baseId}";
const TABLE = `${BASE}/tables/{tableId}`;
const CHANNEL = `${WORKSPACE}/chat-channels/{channelId}`;
const MESSAGE = `${CHANNEL}/messages/{messageId}`;

export const OPERATIONS = {
  readInstructions: get(
    "/api/v1/me/instructions",
    () => import("@/app/api/v1/me/instructions/route"),
  ),
  listWorkspaces: get(
    "/api/v1/workspaces",
    () => import("@/app/api/v1/workspaces/route"),
  ),
  search: get("/api/v1/search", () => import("@/app/api/v1/search/route")),
  listCatalog: get(
    `${WORKSPACE}/catalogs/{catalog}`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/catalogs/[catalog]/route"),
  ),
  listEntryLists: get(
    `${WORKSPACE}/catalogs/{catalog}/lists`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/catalogs/[catalog]/lists/route"),
  ),
  readProjectCatalogs: get(
    "/api/v1/projects/{projectId}/catalogs",
    () => import("@/app/api/v1/projects/[projectId]/catalogs/route"),
  ),
  listTaskFields: get(
    `${WORKSPACE}/fields`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/fields/route"),
  ),
  listTaskFieldOptions: get(
    `${WORKSPACE}/fields/{fieldId}/options`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/fields/[fieldId]/options/route"),
  ),
  readProject: get(
    "/api/v1/projects/{projectId}",
    () => import("@/app/api/v1/projects/[projectId]/route"),
  ),
  listPeople: get(
    `${WORKSPACE}/people`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/people/route"),
  ),
  listProjectTasks: get(
    "/api/v1/projects/{projectId}/tasks",
    () => import("@/app/api/v1/projects/[projectId]/tasks/route"),
  ),
  listWorkspaceTasks: get(
    `${WORKSPACE}/tasks`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/tasks/route"),
  ),
  readTask: get(TASK, () => import("@/app/api/v1/tasks/[taskId]/route")),
  listComments: get(
    `${TASK}/comments`,
    () => import("@/app/api/v1/tasks/[taskId]/comments/route"),
  ),
  readNextTask: get(
    "/api/v1/next-task",
    () => import("@/app/api/v1/next-task/route"),
  ),
  readPage: get(PAGE, () => import("@/app/api/v1/pages/[pageId]/route")),
  listPageFields: get(
    `${PAGE}/fields`,
    () => import("@/app/api/v1/pages/[pageId]/fields/route"),
  ),
  readPageContent: get(
    `${PAGE}/content`,
    () => import("@/app/api/v1/pages/[pageId]/content/route"),
  ),
  readPageOutline: get(
    `${PAGE}/outline`,
    () => import("@/app/api/v1/pages/[pageId]/outline/route"),
  ),
  readSharedPage: get(
    SHARED_PAGE,
    () => import("@/app/api/v1/shared-pages/[pageId]/route"),
  ),
  readSharedPageContent: get(
    `${SHARED_PAGE}/content`,
    () => import("@/app/api/v1/shared-pages/[pageId]/content/route"),
  ),
  readBase: get(BASE, () => import("@/app/api/v1/bases/[baseId]/route")),
  listTables: get(
    `${BASE}/tables`,
    () => import("@/app/api/v1/bases/[baseId]/tables/route"),
  ),
  readTable: get(
    TABLE,
    () => import("@/app/api/v1/bases/[baseId]/tables/[tableId]/route"),
  ),
  listFields: get(
    `${TABLE}/fields`,
    () => import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/route"),
  ),
  listFieldOptions: get(
    `${TABLE}/fields/{fieldId}/options`,
    () =>
      import("@/app/api/v1/bases/[baseId]/tables/[tableId]/fields/[fieldId]/options/route"),
  ),
  listEntries: get(
    `${TABLE}/entries`,
    () => import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/route"),
  ),
  readEntry: get(
    `${TABLE}/entries/{entryId}`,
    () =>
      import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/route"),
  ),
  writeBatch: change(
    "POST",
    "/api/v1/batch",
    () => import("@/app/api/v1/batch/route"),
  ),
  createTask: change(
    "POST",
    "/api/v1/projects/{projectId}/tasks",
    () => import("@/app/api/v1/projects/[projectId]/tasks/route"),
  ),
  changeTask: change(
    "PATCH",
    TASK,
    () => import("@/app/api/v1/tasks/[taskId]/route"),
  ),
  createSubtask: change(
    "POST",
    `${TASK}/subtasks`,
    () => import("@/app/api/v1/tasks/[taskId]/subtasks/route"),
  ),
  setTaskParent: change(
    "PUT",
    `${TASK}/parent`,
    () => import("@/app/api/v1/tasks/[taskId]/parent/route"),
  ),
  addDependency: change(
    "PUT",
    `${TASK}/blocked-by/{blockerId}`,
    () => import("@/app/api/v1/tasks/[taskId]/blocked-by/[blockerId]/route"),
  ),
  removeDependency: change(
    "DELETE",
    `${TASK}/blocked-by/{blockerId}`,
    () => import("@/app/api/v1/tasks/[taskId]/blocked-by/[blockerId]/route"),
  ),
  previewSharing: get(
    `${PLACED}/preview`,
    () =>
      import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/preview/route"),
  ),
  previewMove: get(
    `${PLACED}/move/preview`,
    () =>
      import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/move/preview/route"),
  ),
  addTaskToProject: change(
    "PUT",
    PLACED,
    () => import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/route"),
  ),
  removeTaskFromProject: change(
    "DELETE",
    PLACED,
    () => import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/route"),
  ),
  moveTaskToProject: change(
    "POST",
    `${PLACED}/move`,
    () => import("@/app/api/v1/tasks/[taskId]/projects/[projectId]/move/route"),
  ),
  addComment: change(
    "POST",
    `${TASK}/comments`,
    () => import("@/app/api/v1/tasks/[taskId]/comments/route"),
  ),
  claimTask: change(
    "POST",
    `${TASK}/claim`,
    () => import("@/app/api/v1/tasks/[taskId]/claim/route"),
  ),
  releaseClaim: change(
    "DELETE",
    `${TASK}/claim`,
    () => import("@/app/api/v1/tasks/[taskId]/claim/route"),
  ),
  claimNextTask: change(
    "POST",
    "/api/v1/next-task",
    () => import("@/app/api/v1/next-task/route"),
  ),
  createProjectPage: change(
    "POST",
    "/api/v1/projects/{projectId}/pages",
    () => import("@/app/api/v1/projects/[projectId]/pages/route"),
  ),
  createTeamspacePage: change(
    "POST",
    "/api/v1/teamspaces/{teamspaceId}/pages",
    () => import("@/app/api/v1/teamspaces/[teamspaceId]/pages/route"),
  ),
  createPersonalPage: change(
    "POST",
    "/api/v1/personal-areas/{personalId}/pages",
    () => import("@/app/api/v1/personal-areas/[personalId]/pages/route"),
  ),
  replacePageContent: change(
    "PUT",
    `${PAGE}/content`,
    () => import("@/app/api/v1/pages/[pageId]/content/route"),
  ),
  createEntry: change(
    "POST",
    `${TABLE}/entries`,
    () => import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/route"),
  ),
  changeEntry: change(
    "PATCH",
    `${TABLE}/entries/{entryId}`,
    () =>
      import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/route"),
  ),
  writeEntries: change(
    "POST",
    `${TABLE}/entries/batch`,
    () =>
      import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/batch/route"),
  ),
  createTaskField: change(
    "POST",
    `${WORKSPACE}/fields`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/fields/route"),
  ),
  changeTaskField: change(
    "PATCH",
    `${WORKSPACE}/fields/{fieldId}`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/fields/[fieldId]/route"),
  ),
  changeTaskFieldOption: change(
    "PATCH",
    `${WORKSPACE}/fields/{fieldId}/options/{optionId}`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/fields/[fieldId]/options/[optionId]/route"),
  ),
  addProjectField: change(
    "POST",
    "/api/v1/projects/{projectId}/fields",
    () => import("@/app/api/v1/projects/[projectId]/fields/route"),
  ),
  createCatalogEntry: change(
    "POST",
    `${WORKSPACE}/catalogs/{catalog}`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/catalogs/[catalog]/route"),
  ),
  changeCatalogEntry: change(
    "PATCH",
    `${WORKSPACE}/catalogs/{catalog}/{entryId}`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/catalogs/[catalog]/[entryId]/route"),
  ),
  readChatInbox: get(
    `${WORKSPACE}/chat-inbox`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/chat-inbox/route"),
  ),
  listChatChannels: get(
    `${WORKSPACE}/chat-channels`,
    () => import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/route"),
  ),
  listChatMessages: get(
    `${CHANNEL}/messages`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/route"),
  ),
  readChatThread: get(
    `${MESSAGE}/thread`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/[messageId]/thread/route"),
  ),
  listChatReplies: get(
    `${MESSAGE}/replies`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/[messageId]/replies/route"),
  ),
  readMe: get("/api/v1/me", () => import("@/app/api/v1/me/route")),
  openAgentConversation: change(
    "PUT",
    `${WORKSPACE}/chat-agents/{agentId}/conversation`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-agents/[agentId]/conversation/route"),
  ),
  writeChatMessage: change(
    "POST",
    `${CHANNEL}/messages`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/route"),
  ),
  writeChatReply: change(
    "POST",
    `${MESSAGE}/replies`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/[messageId]/replies/route"),
  ),
  setChatReaction: change(
    "PUT",
    `${MESSAGE}/reactions`,
    () =>
      import("@/app/api/v1/workspaces/[workspaceId]/chat-channels/[channelId]/messages/[messageId]/reactions/route"),
  ),
} satisfies Record<string, Operation>;

export type OperationName = keyof typeof OPERATIONS;
