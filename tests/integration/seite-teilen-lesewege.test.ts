import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Endpoint } from "@/lib/api/contract";
import { endpoints } from "@/lib/api/endpoints";
import type { Actor } from "@/lib/auth/actor";
import { sharedFileContentPath, sharedPagePath } from "@/lib/auth/routes";
import { getWorkspaceBases, listEntryFiles } from "@/lib/bases";
import { listLinkingEntries } from "@/lib/bases/linking";
import {
  getDownload,
  getFile,
  getTextPreview,
  listFileEntries,
  listFilesPage,
  listFileUsages,
  readFileStates,
} from "@/lib/files";
import { getLinkOverview, listLinks } from "@/lib/links";
import { findLinkTargets } from "@/lib/links/targets";
import {
  getWatchState,
  listMentionable,
  listNotifications,
} from "@/lib/notifications";
import {
  getPage,
  getPageCreation,
  getPageSteps,
  getPageView,
  getTrashedPage,
  listPageMoveTargets,
  listPages,
  listPageVersions,
  listTrashedPages,
  previewPageMove,
  publicReturnOf,
  readTargetTitles,
} from "@/lib/pages";
import { listPersonal } from "@/lib/personal";
import { getProject, getWorkspaceProjects } from "@/lib/projects";
import { getSearchChoices, listRestoreTargets, search } from "@/lib/search";
import {
  endShare,
  getPagePublicBases,
  getPublication,
  getPublicSettings,
  getSharedDownload,
  getSharedPage,
  listPublicBaseUses,
  listSharedFiles,
  listSharedSubpages,
  listSharedWithMe,
  previewPublication,
  previewPublicBase,
  readPublicMarks,
  readSharedFileStates,
  readSharedTitles,
  sharePageWithAccount,
  type PageShare,
} from "@/lib/shares";
import { listChanges } from "@/lib/sync";
import { getTeamspace, getWorkspaceTeamspaces } from "@/lib/teamspaces";
import { createApiTokenValue } from "@/lib/tokens/token";
import { changeCursorAt } from "./change-cursor";
import {
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  role,
  roleId,
  setUp,
  sql,
  tearDown,
  team,
  tokens,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { baseUrl, compose, filesScanned, waitFor } from "./stack";
import { RULE_COLUMNS, ruleValues } from "./rule-samples";

// A shared page tells nothing of its place, on no way that reads. Everything around it carries a
// name of its own, and neither these names nor the ids behind them may reach whoever has only the
// share: not from any GET of the API, whatever it is asked for, and not from the operations behind
// the interface. The guest is in a project of its own besides, so that it is not left without any.
vi.mock("@/lib/db", async () => import("./psql-db"));

const run = randomBytes(4).toString("hex");
/** One word, also for the search, that occurs nowhere else. */
const mark = (what: string) => `${what}${run}`;
const hidden = {
  teamspace: mark("geheimort"),
  project: mark("geheimprojekt"),
  base: mark("geheimbase"),
  table: mark("geheimtabelle"),
  entry: mark("geheimeintrag"),
  app: mark("geheimapp"),
  parent: mark("geheimmutter"),
  sibling: mark("geheimgeschwister"),
  child: mark("geheimkind"),
  task: mark("geheimaufgabe"),
  comment: mark("geheimkommentar"),
  board: mark("geheimboard"),
  drawing: mark("geheimzeichnung"),
  folder: mark("geheimordner"),
  view: mark("geheimansicht"),
  file: mark("geheimdatei"),
  elsewhere: mark("geheimanderswo"),
  restricted: mark("geheimeingeschraenkt"),
  formerTitle: mark("geheimvorher"),
  weblink: mark("geheimweblink"),
  bookmark: mark("geheimlesezeichen"),
  linkText: mark("geheimlinktext"),
  member: mark("geheimmitglied"),
  colleague: mark("geheimkollege"),
  channel: mark("geheimchannel"),
  message: mark("geheimnachricht"),
  template: mark("geheimvorlage"),
};
const TITLE = mark("freigabe");
const WORD = mark("inhaltswort");
const PLAN = `${mark("plan")}.txt`;
const PLAN_TEXT = "0123456789";

/** The ids of what lies around the page, those of its place first. */
const around: Record<string, string> = {
  teamspace: team.teamspace,
  project: team.project,
  base: team.base,
  task: team.task,
  sibling: team.page,
  member: ids.member,
  colleague: ids.colleague,
};
const other = {
  table: randomUUID(),
  column: randomUUID(),
  linkField: randomUUID(),
  entry: randomUUID(),
  comment: randomUUID(),
  entryComment: randomUUID(),
  app: randomUUID(),
  grant: randomUUID(),
  folder: randomUUID(),
  attachment: randomUUID(),
  area: randomUUID(),
  view: randomUUID(),
  webhook: randomUUID(),
  baseWebhook: randomUUID(),
  automation: randomUUID(),
  baseAutomation: randomUUID(),
  button: randomUUID(),
  buttonRule: randomUUID(),
  buttonRun: randomUUID(),
  historyLine: randomUUID(),
  operation: randomUUID(),
  undo: randomUUID(),
  // The link of a public share, for those who manage the place.
  publicShare: randomUUID(),
  publicLink: randomBytes(16).toString("hex"),
  taskImport: randomUUID(),
  pageImport: randomUUID(),
  channel: randomUUID(),
  message: randomUUID(),
  template: randomUUID(),
  templatePage: randomUUID(),
  templateUse: randomUUID(),
};
// Of the workspace, whose members may know them.
const common = {
  field: randomUUID(),
  option: randomUUID(),
  group: randomUUID(),
  preview: randomUUID(),
  workspaceView: randomUUID(),
  projectView: randomUUID(),
};
const own = { project: randomUUID(), page: randomUUID() };
const restrictedToken = createApiTokenValue();
const restrictedId = randomUUID();

const page = {} as Record<
  "shared" | "alone" | "top" | "middle" | "leaf" | "last",
  string
>;
const file = {} as Record<
  "plan" | "hidden" | "elsewhere" | "restricted",
  string
>;
const shares = {} as Record<"shared" | "alone" | "top", PageShare>;
let cookie = "";

const guest = actor("guest");
const restrictedGuest: Actor = {
  accountId: ids.guest,
  tokenId: restrictedId,
};
const place = { kind: "teamspace" as const, id: team.teamspace };

const secrets = () => [
  ...Object.values(hidden),
  ...Object.values(around),
  ...Object.values(other),
];
const leaksIn = (text: string) => {
  const lower = text.toLowerCase();
  return secrets().filter((secret) => lower.includes(secret));
};

/** One account asks for everything, more often than it may in a minute. */
const forgetRequests = () =>
  sql(
    `DELETE FROM app.rate_limit_counter WHERE key LIKE '%${ids.guest}%' OR key LIKE '%${restrictedId}%'
  OR key LIKE '%' || (SELECT id FROM app.api_token WHERE token_hash = '${tokens.guest.hash}') || '%'`,
  );

type Who = "session" | "token" | "restricted";
function get(who: Who | Name, path: string, headers = {}) {
  const auth: Record<string, string> =
    who === "session"
      ? { Cookie: cookie }
      : {
          Authorization: `Bearer ${who === "restricted" ? restrictedToken.token : tokens[who === "token" ? "guest" : who].token}`,
        };
  return fetch(new URL(`/api/v1${path}`, baseUrl), {
    headers: { ...auth, ...headers },
    redirect: "manual",
  });
}
/** Everything that an answer says. */
async function said(response: Response): Promise<string> {
  const head = [...response.headers].map((header) => header.join(": "));
  let body = "";
  if (response.headers.get("content-type")?.includes("event-stream")) {
    // It does not end by itself.
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    const end = Date.now() + 1_500;
    while (Date.now() < end) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) =>
          setTimeout(() => resolve(null), end - Date.now()),
        ),
      ]);
      if (!chunk || chunk.done) break;
      body += decoder.decode(chunk.value, { stream: true });
    }
    await reader.cancel().catch(() => {});
  } else {
    body = await response.text();
  }
  return [...head, body].join("\n");
}

/** The ids for every parameter of a path. What is not here is none that a new operation may have. */
const PARAMETERS: Record<string, (path: string) => string[]> = {
  workspaceId: () => [ws.own],
  accountId: () => [ids.guest],
  placeId: () => [team.teamspace],
  projectId: () => [team.project],
  teamspaceId: () => [team.teamspace],
  personalId: () => [other.area],
  baseId: () => [team.base],
  tableId: () => [other.table],
  entryId: () => [other.entry],
  appId: () => [other.app],
  blockId: () => ["block0000000"],
  fieldId: (path) =>
    path.includes("/buttons/")
      ? [other.button]
      : path.includes("/bases/")
        ? [other.column, other.linkField]
        : [common.field],
  optionId: () => [common.option],
  runId: () => [other.buttonRun],
  lineId: () => [other.historyLine],
  operationId: () => [other.operation],
  undoId: () => [other.undo],
  taskId: () => [team.task],
  commentId: (path) => [
    path.includes("/bases/") ? other.entryComment : other.comment,
  ],
  attachmentId: () => [other.attachment],
  folderId: () => [other.folder],
  groupId: () => [common.group],
  roleId: () => [roleId("project_viewer")],
  webhookId: (path) => [
    path.includes("/bases/") ? other.baseWebhook : other.webhook,
  ],
  automationId: (path) => [
    path.includes("/bases/") ? other.baseAutomation : other.automation,
  ],
  workflowId: () => [other.automation, other.baseAutomation],
  importId: (path) => [
    path.includes("/page-imports/") ? other.pageImport : other.taskImport,
  ],
  viewId: (path) => [
    path.includes("/bases/") ||
    path.includes("/base-views/") ||
    path.includes("/projects/")
      ? other.view
      : path.includes("/project-views/")
        ? common.projectView
        : common.workspaceView,
  ],
  formId: () => [other.view],
  previewId: () => [common.preview],
  channelId: () => [other.channel],
  messageId: () => [other.message],
  templateId: () => [other.template],
  partId: () => [other.templatePage],
  useId: () => [other.templateUse],
  boardId: () => [around.board!],
  elementId: () => [around.element!],
  asset: () => ["image", "icon"],
  number: () => ["1", "2"],
  pageId: () => [
    page.shared,
    page.alone,
    page.middle,
    around.parent!,
    around.sibling!,
    around.child!,
  ],
  fileId: () => Object.values(file),
};
const HIT_FIELDS =
  "kind,id,title,titleMatches,parent,path,pageType,workspace,place,excerpt,section,contentState,updatedOn,updatedAt,person,deletion,message";
const CLEANUPS = ["unused", "archived", "not_opened", "old_versions"].map(
  (list) => `list=${list}`,
);
/** What some operations have to be asked with. The others are asked without anything. */
const QUERIES: Record<string, () => string[]> = {
  "/api/v1/workspaces/{workspaceId}/project-counts": () => ["groupBy=status"],
  "/api/v1/projects/{projectId}/task-counts": () => ["groupBy=status"],
  "/api/v1/workspaces/{workspaceId}/task-counts": () => [
    "groupBy=status",
    "groupBy=project",
  ],
  "/api/v1/tasks/{taskId}/restore/preview": () => [`projectId=${team.project}`],
  "/api/v1/tasks/{taskId}/projects/{projectId}/move/preview": () => [
    `to=${own.project}`,
  ],
  "/api/v1/tasks/{taskId}/versions/compare": () => ["from=1&to=2"],
  "/api/v1/pages/{pageId}/versions/compare": () => ["from=1&to=2"],
  "/api/v1/workspaces/{workspaceId}/fields/{fieldId}/conversion": () => [
    "type=number",
  ],
  "/api/v1/bases/{baseId}/tables/{tableId}/fields/{fieldId}/conversion": () => [
    "type=number",
  ],
  "/api/v1/pages/{pageId}/place/preview": () => [
    `teamspaceId=${team.teamspace}`,
    `projectId=${own.project}`,
  ],
  "/api/v1/pages/{pageId}/restore/preview": () => [
    `teamspaceId=${team.teamspace}`,
    `projectId=${own.project}`,
  ],
  "/api/v1/boards/{boardId}/versions/compare": () => ["from=1&to=2"],
  "/api/v1/boards/{boardId}/place/preview": () => [
    `teamspaceId=${team.teamspace}`,
    `projectId=${own.project}`,
  ],
  "/api/v1/boards/{boardId}/restore/preview": () => [
    `teamspaceId=${team.teamspace}`,
    `projectId=${own.project}`,
  ],
  "/api/v1/projects/{projectId}/files/search": () => ["name=e"],
  "/api/v1/teamspaces/{teamspaceId}/files/search": () => ["name=e"],
  "/api/v1/personal-areas/{personalId}/files/search": () => ["name=e"],
  "/api/v1/bases/{baseId}/files/search": () => ["name=e"],
  "/api/v1/workspaces/{workspaceId}/chat-channels/{channelId}/candidates":
    () => ["search=e"],
  "/api/v1/workspaces/{workspaceId}/chat-links": () => [
    `targets=page:${page.shared},file:${file.plan}`,
  ],
  "/api/v1/workspaces/{workspaceId}/file-cleanup": () => CLEANUPS,
  "/api/v1/projects/{projectId}/file-cleanup": () => CLEANUPS,
  "/api/v1/teamspaces/{teamspaceId}/file-cleanup": () => CLEANUPS,
  "/api/v1/bases/{baseId}/file-cleanup": () => CLEANUPS,
  "/api/v1/personal-areas/{personalId}/file-cleanup": () => CLEANUPS,
  "/api/v1/pages/{pageId}/content": () => ["format=json", "format=html"],
  "/api/v1/shared-pages/{pageId}/content": () => [
    "format=markdown",
    "format=html",
  ],
  "/api/v1/workspaces/{workspaceId}/changes": () => [
    `after=${changeCursorAt(ws.own, 0)}`,
  ],
  "/api/v1/workspaces/{workspaceId}/changes/stream": () => [
    `after=${changeCursorAt(ws.own, 0)}`,
  ],
  "/api/v1/me/calendar-dates": () => ["from=2026-12-01&to=2026-12-31"],
  "/api/v1/search": () => [
    `fields=${HIT_FIELDS}`,
    `fields=${HIT_FIELDS}&state=deleted`,
    `fields=${HIT_FIELDS}&q=${WORD}`,
    `fields=${HIT_FIELDS}&place=${team.teamspace}`,
  ],
};
function addressesOf({ path, query }: Endpoint): string[] {
  let paths = [path];
  for (const [part, name] of path.matchAll(/\{(\w+)\}/g)) {
    const values = PARAMETERS[name!]?.(path);
    if (!values) throw new Error(`No id for ${name} in ${path}`);
    paths = paths.flatMap((it) => values.map((id) => it.replace(part, id)));
  }
  const queries = QUERIES[path]?.();
  if (!queries && query && !query.safeParse({}).success) {
    throw new Error(`No query for ${path}`);
  }
  return paths
    .map((it) => it.replace("/api/v1", ""))
    .flatMap((it) => queries?.map((text) => `${it}?${text}`) ?? [it]);
}

const upload = (at: string, name: string, content: string) =>
  ok(call("member", "POST", `/${at}/files?name=${name}`, content), 201);
const create = (title: string, content = "", parentId?: string) =>
  ok(
    call("member", "POST", `/teamspaces/${team.teamspace}/pages`, {
      ...newPage(title, content),
      parentId,
    }),
    201,
  );
const versionOf = (id: string) =>
  Number(sql(`SELECT version FROM app.page WHERE id = '${id}'`));
async function share(id: string, subpages = false): Promise<PageShare> {
  const result = await sharePageWithAccount(actor("owner"), id, ids.guest, {
    roleId: roleId("project_viewer"),
    subpages,
  });
  if (result.status !== "shared") throw new Error(result.status);
  return result.share;
}

/** Everything that belongs to the place and leads to the page, as far as the API does not make it. */
function insertAround(): void {
  const T = team;
  admin(`UPDATE app.auth_user SET name = '${hidden.member}' WHERE id = '${ids.member}';
UPDATE app.auth_user SET name = '${hidden.colleague}' WHERE id = '${ids.colleague}';
UPDATE app.teamspace SET name = '${hidden.teamspace}' WHERE id = '${T.teamspace}';
UPDATE app.project SET name = '${hidden.project}' WHERE id = '${T.project}';
UPDATE app.base SET name = '${hidden.base}' WHERE id = '${T.base}';
UPDATE app.task SET title = '${hidden.task}' WHERE id = '${T.task}';
UPDATE app.page SET title = '${hidden.sibling}' WHERE id = '${T.page}';
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${other.table}', '${ws.own}', '${T.base}', '${hidden.table}', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, multiple, position) VALUES
  ('${other.column}', '${ws.own}', '${T.base}', '${other.table}', 'Name', 'text', NULL, 1),
  ('${other.linkField}', '${ws.own}', '${T.base}', '${other.table}', 'Seite', 'link', true, 2),
  ('${other.button}', '${ws.own}', '${T.base}', '${other.table}', 'Knopf', 'button', NULL, 3);
INSERT INTO app.base_button (field_id, workspace_id, base_id, table_id, label) VALUES ('${other.button}', '${ws.own}', '${T.base}', '${other.table}', 'Los');
INSERT INTO app.base_link (field_id, workspace_id, base_id, table_id, target_kind) VALUES ('${other.linkField}', '${ws.own}', '${T.base}', '${other.table}', 'page');
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${other.entry}', '${ws.own}', '${T.base}', '${other.table}', jsonb_build_object('${other.column}', '${hidden.entry}'), 1);
INSERT INTO app.base_entry_link (field_id, base_id, entry_id, target_page_id, position, target_position)
  VALUES ('${other.linkField}', '${T.base}', '${other.entry}', '${page.shared}', 1, 1);
INSERT INTO app.base_entry_file (workspace_id, base_id, entry_id, file_id, position)
  VALUES ('${ws.own}', '${T.base}', '${other.entry}', '${file.elsewhere}', 1);
INSERT INTO app.base_entry_description (entry_id, workspace_id, base_id, text) VALUES ('${other.entry}', '${ws.own}', '${T.base}', '${hidden.entry}');
INSERT INTO app.base_entry_reference (entry_id, workspace_id, target_page_id) VALUES ('${other.entry}', '${ws.own}', '${page.shared}');
INSERT INTO app.base_comment (id, entry_id, body) VALUES ('${other.entryComment}', '${other.entry}', '${hidden.comment}');
INSERT INTO app.base_history_line (id, workspace_id, base_id, table_id, kind, created_by, actor)
  VALUES ('${other.historyLine}', '${ws.own}', '${T.base}', '${other.table}', 'edit', '${ids.member}', '${ids.member} - -');
INSERT INTO app.base_history_part (line_id, operation_id, base_id, table_id, changes, created, changed, deleted, restored, fields)
  VALUES ('${other.historyLine}', '${other.operation}', '${T.base}', '${other.table}', 1, 0, 1, 0, 0, '{${other.column},${other.linkField}}');
INSERT INTO app.base_history_change (entry_id, operation_id, line_id, table_id, kind, counted, before, after, changed_at)
  VALUES ('${other.entry}', '${other.operation}', '${other.historyLine}', '${other.table}', 'changed', true, '{}',
          jsonb_build_object('${other.column}', '${hidden.entry}', '${other.linkField}', ARRAY['${page.shared}']), now());
INSERT INTO app.base_undo (id, workspace_id, base_id, line_id, up_to, unfinished, status, gone)
  VALUES ('${other.undo}', '${ws.own}', '${T.base}', '${other.historyLine}', 1, '{}', 'done', 0);
INSERT INTO app.base_undo_entry (undo_id, n, entry_id, table_id, is_new, has_links, kept)
  VALUES ('${other.undo}', 1, '${other.entry}', '${other.table}', false, false, '[{"field": "${other.column}", "reason": "changed"}]');
INSERT INTO app.base_view (id, workspace_id, base_id, table_id, created_by, name, presentation, options, position)
  VALUES ('${other.view}', '${ws.own}', '${T.base}', '${other.table}', '${ids.member}', '${hidden.view}', 'table', '{}', 1);
INSERT INTO app.base_page_view (id, workspace_id, base_id, table_id, page_id, presentation, options)
  VALUES ('${other.view}', '${ws.own}', '${T.base}', '${other.table}', '${page.shared}', 'table', '{}');
INSERT INTO app.base_page_form (id, workspace_id, base_id, table_id, page_id, settings)
  VALUES ('${other.view}', '${ws.own}', '${T.base}', '${other.table}', '${page.shared}',
          '{"title": "${hidden.view}", "fields": [{"fieldId": "${other.column}"}]}');
INSERT INTO app.base_app (id, workspace_id, base_id, name, position) VALUES ('${other.app}', '${ws.own}', '${T.base}', '${hidden.app}', 1);
INSERT INTO app.base_app_draft (id, workspace_id, base_id, document)
  SELECT id, workspace_id, base_id, '{"version": 1, "pages": []}' FROM app.base_app WHERE id = '${other.app}';
INSERT INTO app.base_app_version (app_id, workspace_id, base_id, number, document, views, shown)
  SELECT id, workspace_id, base_id, 1, document, '{}', jsonb_build_object('app', document, 'views', '{}'::jsonb)
    FROM app.base_app_draft WHERE id = '${other.app}';
INSERT INTO app.base_app_access (id, workspace_id, base_id, app_id, user_id, level)
  VALUES ('${other.grant}', '${ws.own}', '${T.base}', '${other.app}', '${ids.colleague}', 'edit');
INSERT INTO app.saved_view (id, workspace_id, project_id, created_by, name, presentation, options, position)
  VALUES ('${other.view}', '${ws.own}', '${T.project}', '${ids.member}', '${hidden.view}', 'list', '{}', 1);
INSERT INTO app.workspace_view (id, workspace_id, created_by, kind, name, options, position) VALUES ('${common.workspaceView}', '${ws.own}', '${ids.owner}', 'tasks', 'V', '{}', 1);
INSERT INTO app.project_list_view (id, workspace_id, created_by, name, presentation, options, position) VALUES ('${common.projectView}', '${ws.own}', '${ids.owner}', 'V', 'table', '{}', 1);
INSERT INTO app.task_comment (id, task_id, workspace_id, body) VALUES ('${other.comment}', '${T.task}', '${ws.own}', '${hidden.comment}');
INSERT INTO app.file_folder (id, workspace_id, place_id, name) VALUES ('${other.folder}', '${ws.own}', '${T.teamspace}', '${hidden.folder}');
INSERT INTO app.task_attachment (id, task_id, workspace_id, project_id, file_id) VALUES ('${other.attachment}', '${T.task}', '${ws.own}', '${T.project}', '${file.elsewhere}');
INSERT INTO app.personal (id, workspace_id, owner_id) VALUES ('${other.area}', '${ws.own}', '${ids.member}');
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret, paused_at, pause_reason)
  VALUES ('${other.webhook}', '${ws.own}', '${T.project}', '${ids.owner}', 'https://example.invalid/', '{task.created}', 'x', now(), 'manual');
INSERT INTO app.webhook (id, workspace_id, base_id, account_id, url, events, secret, paused_at, pause_reason)
  VALUES ('${other.baseWebhook}', '${ws.own}', '${T.base}', '${ids.owner}', 'https://example.invalid/', '{entry.created}', 'x', now(), 'manual');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}, paused_at, pause_reason)
  VALUES ('${other.automation}', '${ws.own}', '${T.project}', '${ids.owner}', ${ruleValues({ trigger: { type: "task.created" }, action: { type: "notify", accountId: null } })}, now(), 'manual');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}, paused_at, pause_reason)
  VALUES ('${other.baseAutomation}', '${ws.own}', '${T.base}', '${ids.owner}', ${ruleValues({ trigger: { type: "entry.created", tableId: other.table }, action: { type: "notify", accountId: ids.owner } })}, now(), 'manual');
INSERT INTO app.automation (id, workspace_id, place_id, account_id, ${RULE_COLUMNS}, paused_at, pause_reason)
  VALUES ('${other.buttonRule}', '${ws.own}', '${T.base}', '${ids.owner}', ${ruleValues({ trigger: { type: "entry.button_pressed", tableId: other.table, fieldId: other.button }, action: { type: "notify", accountId: ids.owner } })}, now(), 'manual');
INSERT INTO app.automation_run (id, automation_id, workspace_id, object_type, object_id, occasion, happened_at, status, finished_at, pressers)
  VALUES ('${other.buttonRun}', '${other.buttonRule}', '${ws.own}', 'base_entry', '${other.entry}', 'event:${randomUUID()}', now(), 'done', now(), '{${ids.owner}}');
INSERT INTO app.task_import (id, workspace_id, project_id, created_by, source, format_version, task_count, comment_count, status)
  VALUES ('${other.taskImport}', '${ws.own}', '${T.project}', '${ids.member}', 'I', 1, 0, 0, 'previewed');
INSERT INTO app.page_import (id, workspace_id, place_id, created_by, source, status, page_count, file_count)
  VALUES ('${other.pageImport}', '${ws.own}', '${T.teamspace}', '${ids.member}', 'I', 'previewed', 0, 0);
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${common.field}', '${ws.own}', 'F', 'single_select');
INSERT INTO app.field_option (id, workspace_id, definition_id, name, color, position) VALUES ('${common.option}', '${ws.own}', '${common.field}', 'O', 'red', 1);
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${common.group}', '${ws.own}', 'G');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${common.group}', '${ws.own}', '${ids.guest}');
INSERT INTO app.link_preview (id, workspace_id, url, url_hash, status, pending, title) VALUES ('${common.preview}', '${ws.own}', 'https://example.org/', repeat('a', 64), 'ready', false, 'Beispiel');
INSERT INTO app.chat_channel (id, workspace_id, kind, name, created_by) VALUES ('${other.channel}', '${ws.own}', 'private', '${hidden.channel}', '${ids.member}');
INSERT INTO app.chat_message (id, channel_id, position, seq, created_by, body) VALUES ('${other.message}', '${other.channel}', 1, 1, '${ids.member}', '${hidden.message}');
UPDATE app.chat_head SET last_position = 1, last_seq = 1 WHERE channel_id = '${other.channel}';
INSERT INTO app.template (id, workspace_id, kind, name, format, source_id, with_subpages, created_by)
  VALUES ('${other.template}', '${ws.own}', 'page', '${hidden.template}', 1, '${T.page}', false, '${ids.member}');
INSERT INTO app.template_part (template_id, workspace_id, id, kind, position, title, format, details, content)
  VALUES ('${other.template}', '${ws.own}', '${other.templatePage}', 'page', 0, '${hidden.template}', 6,
    '{"labels": [], "fields": [], "symbol": null}', '{"formatVersion": 6, "type": "doc", "content": []}');
INSERT INTO app.template_use (id, workspace_id, template_id, kind, name, created_by)
  VALUES ('${other.templateUse}', '${ws.own}', '${other.template}', 'project', '${hidden.template}', '${ids.member}');
INSERT INTO app.notification (account_id, event, events, count, page_id, actor_id) VALUES
  ('${ids.guest}', 'page_change', '{page_change}', 2, '${page.shared}', '${ids.colleague}');
INSERT INTO app.watch (account_id, page_id, state) VALUES ('${ids.colleague}', '${page.shared}', 'watching');
INSERT INTO app.public_share (id, workspace_id, place_id, page_id, token) VALUES ('${other.publicShare}', '${ws.own}', '${T.teamspace}', '${T.page}', '${other.publicLink}');
INSERT INTO app.public_base (workspace_id, share_id, place_id, page_id, base_id, table_id, definition, print, created_by)
  VALUES ('${ws.own}', '${other.publicShare}', '${T.teamspace}', '${T.page}', '${T.base}', '${other.table}', '{}', '', '${ids.owner}');`);
}

beforeAll(async () => {
  setUp();
  // The guest is alone in a project of its own.
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${own.project}', '${ws.own}', 'Eigenes');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${own.project}', '${ws.own}', 'project', '${ids.guest}', ${role("project_viewer")});
INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${restrictedId}', '${ids.guest}', 'beschraenkt', '${restrictedToken.hash}', '${restrictedToken.displayPrefix}', '{}', ARRAY['${own.project}', '${team.teamspace}']::uuid[]);`);
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const session = randomBytes(24).toString("hex");
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.guest}');`,
  );

  const T = `teamspaces/${team.teamspace}`;
  file.plan = (await upload(T, PLAN, PLAN_TEXT)).id;
  file.hidden = (await upload(T, `${hidden.file}.txt`, "a")).id;
  file.restricted = (await upload(T, `${hidden.restricted}.txt`, "b")).id;
  file.elsewhere = (
    await upload(`projects/${team.project}`, `${hidden.elsewhere}.txt`, "c")
  ).id;
  await filesScanned(ws.own);

  const board = await ok(
    call("member", "POST", `/${T}/boards`, { name: hidden.board }),
    201,
  );
  around.board = board.id;
  const drawn = await ok<{ added: string[] }>(
    call("member", "POST", `/boards/${board.id}/elements`, {
      add: [{ type: "rectangle", text: hidden.drawing }],
    }),
  );
  around.element = drawn.added[0]!;

  around.parent = (await create(hidden.parent)).id;
  page.alone = (await create(mark("allein"))).id;
  const inside = `/workspaces/${ws.own}/wissen/${team.teamspace}/seiten/${around.parent}`;
  const absolute = `${new URL(baseUrl).origin}/workspaces/${ws.own}/projekte/${team.project}`;
  const shown = await create(
    hidden.formerTitle,
    [
      `# Kopf ${WORD}`,
      `Mutter :ref[x]{page="${around.parent}"}, Geschwister :ref[x]{page="${team.page}"}, Aufgabe :ref[x]{task="${team.task}"}, Projekt :ref[x]{project="${team.project}"}, Ort :ref[x]{teamspace="${team.teamspace}"}, Person :mention[x]{account="${ids.colleague}"}`,
      `Auch geteilt :ref[x]{page="${page.alone}"}, Datei :ref[x]{file="${file.plan}"}`,
      `Adressen :web[${hidden.weblink}]{href="${absolute}"} und [${hidden.linkText}](${inside}) und [Fremd](https://example.org/)`,
      `::bookmark[${hidden.bookmark}]{href="${absolute}"}`,
      `::bookmark[x]{task="${team.task}"}`,
      `::image[Plan]{file="${file.plan}"}`,
      `::file[x]{file="${file.elsewhere}"}`,
      `::file[x]{file="${file.restricted}"}`,
    ].join("\n\n"),
    around.parent,
  );
  page.shared = shown.id;
  await ok(
    call("member", "PATCH", `/pages/${page.shared}`, {
      version: shown.version,
      title: TITLE,
    }),
  );
  around.child = (await create(hidden.child, "", page.shared)).id;
  // Shared by itself, although it lies below the shared page.
  await ok(
    call("member", "PUT", `/pages/${page.alone}/position`, {
      version: versionOf(page.alone),
      parentId: page.shared,
    }),
  );
  page.top = (await create(mark("oben"), "", around.parent)).id;
  page.middle = (await create(mark("mitte"), "", page.top)).id;
  page.leaf = (await create(mark("unten"), "", page.middle)).id;
  page.last = (await create(mark("zuletzt"), "", page.top)).id;
  await ok(
    call("member", "PUT", `/pages/${page.shared}/links/task/${team.task}`),
  );
  // The board leads to the page and a task, shows its file and holds the word that finds it.
  await ok(
    call("member", "PUT", `/boards/${board.id}/links/page/${page.shared}`),
  );
  await ok(
    call("member", "PUT", `/boards/${board.id}/links/task/${team.task}`),
  );
  await ok(
    call("member", "POST", `/boards/${board.id}/elements`, {
      add: [
        {
          type: "text",
          text: `${hidden.drawing} ${WORD}`,
          link: `${new URL(baseUrl).origin}/workspaces/${ws.own}/wissen/${team.teamspace}/seiten/${page.shared}`,
        },
        { type: "image", file: file.plan },
      ],
    }),
  );
  insertAround();
  admin(`UPDATE app.file SET only_for = '${ids.colleague}' WHERE id = '${file.restricted}';
UPDATE app.page_version SET content = ':ref[x]{page="${page.shared}"}' WHERE page_id = '${team.page}';
BEGIN;
WITH added AS (
  INSERT INTO app.page (id, workspace_id, place_id, position, title)
    SELECT '${own.page}', workspace_id, '${own.project}', 1, 'Eigene Seite' FROM app.page WHERE id = '${page.shared}'
  RETURNING id, workspace_id, title)
INSERT INTO app.page_version (page_id, workspace_id, number, title, content)
  SELECT id, workspace_id, 1, title, 'Siehe :ref[x]{page="${page.shared}"}' FROM added;
COMMIT;`);
  Object.assign(around, {
    hiddenFile: file.hidden,
    elsewhere: file.elsewhere,
    restricted: file.restricted,
    teamFile: team.file,
  });

  shares.shared = await share(page.shared);
  shares.alone = await share(page.alone);
  shares.top = await share(page.top, true);

  const followed = await waitFor(
    async () =>
      sql(`SELECT (SELECT count(*) FROM app.page_file_usage WHERE page_id = '${page.shared}' AND file_id = '${file.plan}') > 0
  AND EXISTS (SELECT 1 FROM app.search_entry WHERE kind = 'page' AND object_id = '${page.shared}' AND body LIKE '%${WORD}%')
  AND EXISTS (SELECT 1 FROM app.search_entry WHERE kind = 'board' AND object_id = '${around.board}' AND body LIKE '%${WORD}%')
  AND EXISTS (SELECT 1 FROM app.board_reference WHERE target_page_id = '${page.shared}')
  AND EXISTS (SELECT 1 FROM app.board_file_usage WHERE file_id = '${file.plan}')`),
    (done) => done === "t",
    60_000,
    200,
  );
  expect(followed).toBe("t");
}, 240_000);
afterAll(tearDown);

describe("the answers of the API", () => {
  it.each<Who>(["session", "token", "restricted"])(
    "tell nothing around the page to the guest by %s",
    async (who) => {
      const reads = endpoints.filter(({ method }) => method === "GET");
      let asked = 0;
      const leaks: string[] = [];
      for (const endpoint of reads) {
        for (const address of addressesOf(endpoint)) {
          if (asked++ % 20 === 0) forgetRequests();
          const response = await get(who, address);
          const { status } = response;
          const text = await said(response);
          expect(
            [200, 206, 403, 404, 409, 410],
            `${address}: ${text}`,
          ).toContain(status);
          for (const leak of leaksIn(text)) {
            // The token names the places it was itself restricted to.
            if (address === "/me" && leak === team.teamspace) continue;
            leaks.push(`${address}: ${leak}`);
          }
          // The token is restricted to other places, so it finds nothing of the page at all.
          if (who === "restricted" && text.toLowerCase().includes(TITLE)) {
            leaks.push(`${address}: the page itself`);
          }
        }
      }
      expect(leaks).toEqual([]);
      expect(asked).toBeGreaterThan(reads.length);
    },
    600_000,
  );

  it("would be caught telling it, and do tell a member", async () => {
    const answers = [
      `/pages/${page.shared}`,
      `/pages/${page.shared}/content?format=html`,
      `/pages/${page.shared}/links`,
      `/files/${file.elsewhere}/usages`,
      `/files/${file.plan}/usages`,
      `/boards/${around.board}/links`,
      `/bases/${team.base}/history`,
      `/bases/${team.base}/history/${other.historyLine}/entries`,
      `/bases/${team.base}/history/undos/${other.undo}`,
      `/search?q=${TITLE}`,
      `/search?q=${WORD}&kind=board`,
    ];
    for (const address of answers) {
      const response = await get("member", address);
      expect(response.status, address).toBe(200);
      expect(leaksIn(await said(response)), address).not.toEqual([]);
    }
  });

  it("stay silent on every way through the place", async () => {
    const id = page.shared;
    for (const address of [
      `/pages/${id}`,
      `/pages/${id}/content`,
      `/pages/${id}/content?format=json`,
      `/pages/${id}/outline`,
      `/pages/${id}/versions`,
      `/pages/${id}/versions/1/content`,
      `/pages/${id}/links`,
      `/pages/${id}/base-entries`,
      `/pages/${id}/mentionable`,
      `/pages/${id}/watch`,
      `/pages/${id}/export`,
      `/pages/${id}/export/archive`,
      `/pages/${id}/deletion-preview`,
      `/files/${file.plan}`,
      `/files/${file.plan}/content`,
      `/files/${file.plan}/usages`,
      `/teamspaces/${team.teamspace}`,
      `/teamspaces/${team.teamspace}/export/pages`,
      `/shared-pages/${around.parent}`,
      `/shared-pages/${around.child}`,
      `/shared-pages/${team.page}/content`,
    ]) {
      const known = await get("token", address);
      const unknown = await get(
        "token",
        address
          .replace(id, randomUUID())
          .replace(file.plan, randomUUID())
          .replace(team.teamspace, randomUUID())
          .replace(around.parent!, randomUUID())
          .replace(around.child!, randomUUID())
          .replace(team.page, randomUUID()),
      );
      expect(known.status, address).toBe(404);
      // What is hidden and what does not exist are the same.
      expect(await known.text(), address).toBe(await unknown.text());
      expect(unknown.status, address).toBe(404);
    }
  });

  it("give the guest the page itself", async () => {
    for (const who of ["session", "token"] as const) {
      const listed = await (
        await get(who, `/workspaces/${ws.own}/shared-pages`)
      ).json();
      expect(listed).toEqual({
        data: [
          { id: page.alone, title: mark("allein"), canEdit: false },
          { id: page.shared, title: TITLE, canEdit: false },
          { id: page.top, title: mark("oben"), canEdit: false },
        ],
        nextCursor: null,
      });
      const response = await get(who, `/shared-pages/${page.shared}`);
      expect(await response.json()).toEqual({
        id: page.shared,
        workspaceId: ws.own,
        title: TITLE,
        version: expect.any(Number),
        updatedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
        canEdit: false,
        protection: "none",
        path: [],
        hasSubpages: false,
      });
      const files = await get(who, `/shared-pages/${page.shared}/files`);
      expect(await files.json()).toEqual({
        data: [
          {
            id: file.plan,
            name: PLAN,
            contentType: "application/octet-stream",
            size: PLAN_TEXT.length,
            scanStatus: expect.stringMatching(/^(clean|unscanned)$/),
          },
        ],
        nextCursor: null,
      });
    }
  });

  it("show its content with 'Keine Berechtigung' for everything around it", async () => {
    const read = async (format: string) => {
      const response = await get(
        "session",
        `/shared-pages/${page.shared}/content?format=${format}`,
      );
      expect(response.status).toBe(200);
      // It would count the changes.
      expect(response.headers.get("etag")).toBeNull();
      return response.text();
    };
    const [html, markdown] = [await read("html"), await read("markdown")];
    // Two pages, task, project, teamspace, person, weblink, link, two bookmarks and two files.
    expect(html.match(/Keine Berechtigung/g)).toHaveLength(12);
    for (const text of [html, markdown]) {
      expect(leaksIn(text)).toEqual([]);
      expect(text).toContain(WORD);
      expect(text).toContain(mark("allein"));
      expect(text).toContain("https://example.org/");
    }
    expect(html).toContain(
      `<a href="${sharedPagePath(ws.own, page.alone)}">${mark("allein")}</a>`,
    );
    const content = sharedFileContentPath(page.shared, file.plan);
    expect(html).toContain(`<img src="${content}"`);
    expect(html).toContain(`<a href="${content}">${PLAN}</a>`);
    // The revision that a change is based on is for whoever may edit.
    const guestEdits = (key: string) =>
      admin(
        `UPDATE app.page_share SET role_id = ${role(key)} WHERE id = '${shares.shared.id}';`,
      );
    guestEdits("project_editor");
    try {
      const response = await get(
        "session",
        `/shared-pages/${page.shared}/content`,
      );
      expect(response.headers.get("etag")).toMatch(/^"\d+"$/);
      expect(leaksIn(await response.text())).toEqual([]);
    } finally {
      guestEdits("project_viewer");
    }
  });

  it("open its files and no others, also in parts", async () => {
    const at = (id: string, of = page.shared) =>
      `/shared-pages/${of}/files/${id}/content`;
    const whole = await get("session", at(file.plan));
    expect(whole.status).toBe(200);
    expect(whole.headers.get("content-disposition")).toContain(PLAN);
    expect(whole.headers.get("x-content-type-options")).toBe("nosniff");
    // Not the number of the version.
    const etag = whole.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(await whole.text()).toBe(PLAN_TEXT);
    const part = await get("token", at(file.plan), {
      Range: "bytes=2-4",
      "If-Range": etag,
    });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
    expect(await part.text()).toBe("234");

    const none = await get("token", at(randomUUID()));
    expect(none.status).toBe(404);
    const body = await none.text();
    for (const address of [
      at(file.hidden),
      at(file.elsewhere),
      at(file.restricted),
      at(team.file),
      at(file.plan, page.alone),
      at(file.plan, around.parent),
    ]) {
      const response = await get("token", address);
      expect(response.status, address).toBe(404);
      expect(await response.text(), address).toBe(body);
    }
  });

  it("leave a reference to it from elsewhere closed", async () => {
    const response = await get("token", `/pages/${own.page}/content`);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("Keine Berechtigung");
    expect(text).not.toContain(TITLE);
  });
});

describe("pages below each other", () => {
  it("are told as far as one share reaches", async () => {
    const at = (id: string) => getSharedPage(guest, id);
    const ref = (key: keyof typeof page, title: string) => ({
      id: page[key],
      title: mark(title),
    });
    expect(await at(page.top)).toMatchObject({ path: [], hasSubpages: true });
    expect(await at(page.leaf)).toMatchObject({
      path: [ref("top", "oben"), ref("middle", "mitte")],
      hasSubpages: false,
    });
    const below = await listSharedSubpages(guest, page.top, {
      limit: 1,
      after: null,
    });
    expect(below).toEqual({
      items: [{ ...ref("middle", "mitte"), hasSubpages: true }],
      next: page.middle,
    });
    expect(
      await listSharedSubpages(guest, page.top, {
        limit: 1,
        after: below!.next,
      }),
    ).toEqual({
      items: [{ ...ref("last", "zuletzt"), hasSubpages: false }],
      next: null,
    });
  });

  it("tell nothing of each other when they are shared by themselves", async () => {
    // One lies below the other, and a hidden one beside it.
    expect(await getSharedPage(guest, page.alone)).toMatchObject({ path: [] });
    expect(await getSharedPage(guest, page.shared)).toMatchObject({
      hasSubpages: false,
    });
    expect(
      await listSharedSubpages(guest, page.shared, { limit: 10, after: null }),
    ).toEqual({ items: [], next: null });
  });
});

describe("the operations behind the interface", () => {
  const part = { limit: 50, after: null };
  const ways = (who: Actor): Record<string, () => Promise<unknown>> => ({
    "page view": () => getPageView(who, place, page.shared),
    "page view of the parent": () => getPageView(who, place, around.parent!),
    page: () => getPage(who, page.shared),
    "steps of the page": () =>
      getPageSteps(who, place, page.shared, around.parent!),
    "top of the tree": () =>
      listPages(who, place, { ...part, fields: ["id", "title"] }),
    "level of the page": () =>
      listPages(who, place, {
        ...part,
        parentId: around.parent,
        fields: ["id", "title", "lastChange"],
      }),
    "creating a page": () => getPageCreation(who, place),
    history: () =>
      listPageVersions(who, page.shared, { ...part, descending: true }),
    "targets of a move": () => listPageMoveTargets(who, page.shared),
    "preview of a move": () =>
      previewPageMove(who, page.shared, { kind: "project", id: own.project }),
    "page in the trash": () => getTrashedPage(who, place, page.shared),
    "trash of the place": () => listTrashedPages(who, place, part),
    "titles in an editor": () =>
      readTargetTitles(who, page.shared, [
        { kind: "page", id: around.parent! },
        { kind: "account", id: ids.colleague },
      ]),
    teamspace: () => getTeamspace(who, team.teamspace),
    project: () => getProject(who, team.project),
    "teamspaces in the navigation": () =>
      getWorkspaceTeamspaces(who, ws.own, { archived: false }),
    "projects in the navigation": () => getWorkspaceProjects(who, ws.own),
    "bases in the navigation": () =>
      getWorkspaceBases(who, ws.own, { archived: false, counts: true }),
    "personal areas": () => listPersonal(who, ws.own),
    file: () => getFile(who, file.plan),
    "content of a file": () => getDownload(who, file.plan),
    "text of a file": () => getTextPreview(who, file.plan),
    "usages of a file": () => listFileUsages(who, file.plan, part),
    "states of files": () => readFileStates(who, Object.values(file)),
    "files of the place": () =>
      listFilesPage(who, place, { ...part, fields: ["id", "name"] }),
    "files of the workspace": () => listFileEntries(who, ws.own, part),
    links: () => listLinks(who, "page", page.shared, part),
    "linked pages": () => getLinkOverview(who, "page", page.shared),
    "entries of bases": () =>
      listLinkingEntries(who, "page", page.shared, part),
    "targets of a link": () =>
      findLinkTargets(
        who,
        { kind: "page", id: own.page },
        { text: TITLE, kinds: ["page", "task", "project"] },
      ),
    "people to mention": () =>
      listMentionable(who, { kind: "page", id: page.shared }, part),
    watching: () => getWatchState(who, "page", page.shared),
    "watching an entry": () => getWatchState(who, "base_entry", other.entry),
    "people to mention at an entry": () =>
      listMentionable(who, { kind: "base_entry", id: other.entry }, part),
    "files of an entry": () =>
      listEntryFiles(
        who,
        { baseId: team.base, tableId: other.table, entryId: other.entry },
        part,
      ),
    // What is sent to a phone is read with the same operation.
    notifications: () => listNotifications(who, part),
    changes: () => listChanges(who, ws.own, { after: 0, limit: 100 }),
    trash: () =>
      search(who, {
        text: "",
        filter: { deleted: true },
        limit: 50,
        after: null,
        counts: true,
      }),
    "filters of the search": () => getSearchChoices(who),
    "places to restore to": () => listRestoreTargets(who, ws.own),
    "what is public": () => readPublicMarks(who, ws.own),
    "return to a public place": () => publicReturnOf(who, page.shared),
    "public share of the page": () =>
      getPublication(who, { kind: "page", id: page.shared }),
    "public share of the sibling": () =>
      getPublication(who, { kind: "page", id: team.page }),
    "preview of publishing the place": () =>
      previewPublication(who, { kind: "teamspace", id: team.teamspace }),
    "bases of the page that are public": () =>
      getPagePublicBases(who, page.shared),
    "where the base is public": () => listPublicBaseUses(who, team.base),
    "preview of a public base": () =>
      previewPublicBase(who, {
        pageId: page.shared,
        shareId: other.publicShare,
        baseId: team.base,
        viewId: other.view,
      }),
    "public shares of the workspace": () => getPublicSettings(who, ws.own),
    "shared pages": () => listSharedWithMe(who, ws.own, part),
    "shared page": () => getSharedPage(who, page.shared),
    "subpages of the shared page": () =>
      listSharedSubpages(who, page.shared, part),
    "files of the shared page": () => listSharedFiles(who, page.shared, part),
    "states of the files of the shared page": () =>
      readSharedFileStates(who, page.shared, Object.values(file)),
    "titles of the shared page": () =>
      readSharedTitles(who, page.shared, [
        { kind: "page", id: around.parent! },
        { kind: "page", id: page.alone },
        { kind: "account", id: ids.colleague },
        { kind: "teamspace", id: team.teamspace },
        ...Object.values(file).map((id) => ({ kind: "file" as const, id })),
      ]),
  });

  it.each<[string, Actor]>([
    ["guest", guest],
    ["guest with a token of other places", restrictedGuest],
  ])("tell nothing around the page to the %s", async (_, who) => {
    for (const [name, read] of Object.entries(ways(who))) {
      const text = JSON.stringify(await read()) ?? "";
      expect(leaksIn(text), `${name}: ${text}`).toEqual([]);
      if (who === restrictedGuest) expect(text, name).not.toContain(TITLE);
    }
  });

  it("show no notification of it and offer it nowhere", async () => {
    expect((await listNotifications(guest, part)).items).toEqual([]);
    const target = { kind: "page" as const, id: own.page };
    expect(
      await findLinkTargets(guest, target, { text: TITLE, kinds: ["page"] }),
    ).toEqual([]);
  });

  it("name in an open page only what the guest sees", async () => {
    const titles = await readSharedTitles(guest, page.shared, [
      { kind: "page", id: around.parent! },
      { kind: "page", id: page.alone },
      { kind: "page", id: page.leaf },
      { kind: "page", id: own.page },
      { kind: "account", id: ids.colleague },
      { kind: "file", id: file.plan },
      { kind: "file", id: file.hidden },
      { kind: "file", id: file.elsewhere },
      { kind: "file", id: file.restricted },
    ]);
    expect(
      titles.map(({ id, href, content }) => [id, href ?? content]),
    ).toEqual([
      [own.page, expect.stringContaining(own.project)],
      [page.alone, sharedPagePath(ws.own, page.alone)],
      [page.leaf, sharedPagePath(ws.own, page.leaf)],
      [file.plan, sharedFileContentPath(page.shared, file.plan)],
    ]);
  });
});

describe("the search", () => {
  const find = (who: Actor, text: string, filter = {}) =>
    search(who, { text, filter, limit: 50, after: null, counts: true });

  it("finds the page by title and text, without a place", async () => {
    for (const text of [TITLE, WORD, `"kopf ${WORD}"`, `contains:${WORD}`]) {
      const { items, counts } = await find(guest, text);
      expect(items, text).toEqual([
        expect.objectContaining({
          kind: "page",
          id: page.shared,
          title: TITLE,
          place: null,
          path: null,
          pageType: null,
          person: null,
          updatedAt: null,
        }),
      ]);
      expect(counts!.page).toEqual({ count: 1, more: false });
    }
    // With the pages below, whose place it does not say either.
    const { items } = await find(guest, mark("unten"));
    expect(items).toMatchObject([{ id: page.leaf, place: null, path: null }]);
  });

  it("finds nothing by what lies around it, and no file", async () => {
    for (const text of [...Object.values(hidden), mark("plan")]) {
      const { items, counts } = await find(guest, `contains:${text}`);
      expect(items, text).toEqual([]);
      expect(
        Object.values(counts!).every(({ count }) => count === 0),
        text,
      ).toBe(true);
    }
    // The words of a link that leads elsewhere in the place are in nobody's index.
    expect((await find(actor("member"), hidden.linkText)).items).toEqual([]);
  });

  it("matches no filter that would tell of the place", async () => {
    const label = randomUUID();
    admin(`INSERT INTO app.label (id, workspace_id, name, position, color)
  VALUES ('${label}', '${ws.own}', 'Verborgen', 1, 'gray');
INSERT INTO app.page_label (page_id, label_id, workspace_id) VALUES ('${page.shared}', '${label}', '${ws.own}');`);
    for (const filter of [
      { place: [team.teamspace] },
      { page: [around.parent!] },
      { page: [page.shared] },
      { label: [label] },
      { pageType: [label] },
      { person: [ids.member] },
      { archived: true },
      { shared: false },
      { workspace: [ws.other] },
    ]) {
      const { items } = await find(guest, TITLE, filter);
      expect(items, JSON.stringify(filter)).toEqual([]);
    }
    for (const filter of [
      { shared: true },
      { shared: true, place: [own.project] },
      { archived: false },
      { workspace: [ws.own] },
      { kind: ["page" as const] },
    ]) {
      const { items } = await find(guest, TITLE, filter);
      expect(items, JSON.stringify(filter)).toHaveLength(1);
    }
    expect((await getSearchChoices(guest)).shared).toBe(true);
    expect((await getSearchChoices(actor("friend"))).shared).toBe(false);
    admin(`DELETE FROM app.page_label WHERE label_id = '${label}';
DELETE FROM app.label WHERE id = '${label}';`);
  });

  it("finds it for nobody without a share, and in its place for a member", async () => {
    for (const who of [
      actor("friend"),
      actor("outsider"),
      actor("instance"),
      restrictedGuest,
    ]) {
      expect((await find(who, TITLE)).items).toEqual([]);
      expect((await find(who, TITLE)).counts!.page.count).toBe(0);
    }
    expect((await find(actor("member"), TITLE)).items).toMatchObject([
      { id: page.shared, place: { id: team.teamspace } },
    ]);
  });
});

describe("the operations for a shared page", () => {
  const part = { limit: 10, after: null };
  const reads = async (who: Actor) => [
    await getSharedPage(who, page.shared),
    await listSharedSubpages(who, page.shared, part),
    await listSharedFiles(who, page.shared, part),
    await getSharedDownload(who, page.shared, file.plan),
    (
      await readSharedTitles(who, page.shared, [
        { kind: "file", id: file.plan },
      ])
    )[0] ?? null,
  ];
  const nothing = [null, null, null, null, null];

  it("are only for whoever has a share", async () => {
    expect(await reads(guest)).not.toContain(null);
    for (const who of [
      // Two members, one of which edits in the place and finds the page only there.
      actor("friend"),
      actor("colleague"),
      actor("owner"),
      actor("outsider"),
      actor("instance"),
      restrictedGuest,
      { accountId: ids.guest, tokenId: randomUUID() },
    ]) {
      expect(await reads(who), JSON.stringify(who)).toEqual(nothing);
    }
    expect(await listSharedWithMe(actor("friend"), ws.own, part)).toEqual({
      items: [],
      next: null,
    });
    expect(await listSharedWithMe(actor("outsider"), ws.own, part)).toBeNull();
  });

  it("refuse the page while it is in the trash", async () => {
    await ok(
      call("member", "DELETE", `/pages/${page.shared}`, undefined, {
        "If-Match": String(versionOf(page.shared)),
      }),
    );
    try {
      expect(await reads(guest)).toEqual(nothing);
      const found = await search(guest, {
        text: TITLE,
        filter: {},
        limit: 10,
        after: null,
        counts: true,
      });
      expect(found.items).toEqual([]);
    } finally {
      await ok(
        call("member", "POST", `/pages/${page.shared}/restore`, {
          version: versionOf(page.shared),
        }),
      );
    }
    expect(await reads(guest)).not.toContain(null);
  });

  it("refuse the page as soon as the share ends", async () => {
    const version = Number(
      sql(
        `SELECT version FROM app.page_share WHERE id = '${shares.shared.id}'`,
      ),
    );
    expect(await endShare(actor("owner"), shares.shared.id, version)).toEqual({
      status: "ended",
    });
    expect(await reads(guest)).toEqual(nothing);
    for (const path of [
      "",
      "/content",
      "/files",
      `/files/${file.plan}/content`,
    ]) {
      const response = await get(
        "token",
        `/shared-pages/${page.shared}${path}`,
      );
      expect(response.status, path).toBe(404);
    }
    const { data } = await (await get("token", `/search?q=${TITLE}`)).json();
    expect(data).toEqual([]);
  });
});
