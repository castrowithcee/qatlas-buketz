import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import {
  addProjectMember,
  createOwnProject,
  getProject,
  getProjectChoices,
  getWorkspaceProjects,
  listProjects,
} from "@/lib/projects";
import { listFilePlaces } from "@/lib/files";
import { getSearchChoices, listRestoreTargets, search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  newPage,
  ok,
  roleId,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { filesScanned } from "./stack";

// Nobody but its owner and the invited learns of a project in a personal area: neither what is in it,
// nor how much, nor that it exists. That holds for a task as well that also lies in a project of the
// team, and for whatever the team shares with it. The operations run against the runtime role through
// psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const MARK = "Fagottquartett";
/** Everybody who must not notice anything. */
const others = [
  "owner",
  "admin",
  "instance",
  "colleague",
  "guest",
  "outsider",
] as const satisfies readonly Name[];
const inside = ["owner", "admin", "colleague", "guest"] as const;

const field = randomUUID(); // of the workspace, used by nobody but the private project
const known = {
  workspaceId: ws.own,
  projectId: team.project,
  teamspaceId: team.teamspace,
  baseId: team.base,
  pageId: team.page,
  taskId: team.task,
  fileId: team.file,
  fieldId: field,
};
const readable = (values: Record<string, string>, only?: string) =>
  endpoints
    .filter(
      ({ method, path, responses }) =>
        method === "GET" &&
        responses[200] !== "events" &&
        (!only || path.includes(`{${only}}`)),
    )
    .map(({ path }) =>
      path
        .replace(/^\/api\/v1/, "")
        .replace(/\{(\w+)\}/g, (all, name: string) => values[name] ?? all),
    )
    .filter((path) => !path.includes("{"));

const forgetRequests = () => {
  const accounts = Object.values(ids)
    .map((id) => `'${id}'`)
    .join(",");
  admin(`DELETE FROM app.auth_rate_limit WHERE split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));`);
};

const TASK_FIELDS =
  "id,title,version,updatedAt,updatedOn,projects,hiddenProjects,parent,hiddenParent,subtasks,hiddenSubtasks,openSubtasks,blockedBy,blocks,hiddenDependencies,blocked,incomplete,missingFields,customFields";
const start = {} as Record<Name, string>;
async function read(who: Name) {
  const answers: string[] = [];
  for (const path of [
    // An export names the time it was made, and the worker calculates the usage when it is due.
    ...readable(known).filter((path) => !/\/export|\/usage$/.test(path)),
    `/tasks/${team.task}?fields=${TASK_FIELDS}`,
    `/projects/${team.project}/tasks?fields=${TASK_FIELDS}`,
    `/workspaces/${ws.own}/tasks?fields=${TASK_FIELDS}`,
    `/workspaces/${ws.own}/projects?fields=id,name,personalAreaId,members,progress`,
    `/workspaces/${ws.own}/project-counts?groupBy=status`,
    `/workspaces/${ws.own}/fields/${field}/conversion?type=number`,
    "/next-task",
    `/search?q=${MARK}`,
    "/search?state=deleted",
    ...(start[who]
      ? [`/workspaces/${ws.own}/changes?after=${start[who]}`]
      : []),
  ]) {
    const response = await call(who, "GET", path);
    const text = await response.text();
    // A cursor of the changes is another one each time, and the end in the trash counts from now.
    const varying = /\/changes(\?|$)/.test(path)
      ? /"nextCursor":"[^"]*"/
      : path.endsWith("/deletion-preview")
        ? /"restorableUntil":"[^"]*"/
        : /$^/;
    answers.push(`${path} ${response.status} ${text.replace(varying, "")}`);
  }
  return answers;
}
const everything = async () => {
  forgetRequests();
  return Object.fromEntries(
    await Promise.all(others.map(async (n) => [n, await read(n)] as const)),
  );
};

let before: Awaited<ReturnType<typeof everything>>;
let deliveriesBefore = "";
let project = "";
let task: Doc; // in the private project alone
let folder: Doc;
let file: Doc; // in the folder
let trashedFile: Doc;
let page: Doc;
let trashed: Doc;
let purged: Doc;
const section = { id: "" };
const webhook = randomUUID();
const deliveries = () =>
  sql(
    `SELECT count(*) FROM app.webhook_delivery WHERE webhook_id = '${webhook}'`,
  );

const newTask = (title: string, more: object = {}) =>
  ok(
    call("member", "POST", `/projects/${project}/tasks`, { title, ...more }),
    201,
  );
const current = (id: string) =>
  ok(call("member", "GET", `/tasks/${id}?fields=${TASK_FIELDS}`));
const share = (id: string, into: string, version: number) =>
  ok(call("member", "PUT", `/tasks/${id}/projects/${into}`, { version }));
const withVersion = (version: number) => ({ "If-Match": String(version) });

beforeAll(async () => {
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Kosten', 'text');
INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${webhook}', '${ws.own}', '${team.project}', '${ids.owner}', 'https://example.invalid/', '{task.created,task.updated,task.field_changed,comment.created}', 'x');`);
  // The first reading may make something, such as the settings of an account.
  await everything();
  for (const n of inside) {
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call(n, "GET", `/workspaces/${ws.own}/changes`),
    );
    start[n] = nextCursor;
  }
  before = await everything();
  deliveriesBefore = deliveries();

  const created = await createOwnProject(actor("member"), ws.own, MARK);
  if (created.status !== "created") throw new Error(created.status);
  project = created.project.id;
  await ok(
    call("member", "POST", `/projects/${project}/fields`, {
      fieldId: field,
      target: "task",
      required: true,
    }),
    201,
  );
  section.id = (
    await ok(
      call("member", "POST", `/projects/${project}/sections`, { name: MARK }),
      201,
    )
  ).id;
  task = await newTask(MARK, { customFields: { [field]: MARK } });
  trashed = await newTask(`${MARK} Papierkorb`);
  purged = await newTask(`${MARK} weg`);
  folder = await ok(
    call("member", "POST", `/projects/${project}/file-folders`, { name: MARK }),
    201,
  );
  const upload = (name: string, more = "") =>
    ok(
      call(
        "member",
        "POST",
        `/projects/${project}/files?name=${name}.txt${more}`,
        MARK,
      ),
      201,
    );
  file = await upload(MARK, `&folder=${folder.id}`);
  trashedFile = await upload(`${MARK}-Papierkorb`);
  page = await ok(
    call("member", "POST", `/projects/${project}/pages`, newPage(MARK, MARK)),
    201,
  );
  await filesScanned(ws.own);
  await ok(
    call("member", "POST", "/files/delete", { files: [trashedFile.id] }),
  );

  // What the private things name by themselves: a page, a file, a task that they wait for, a parent.
  await ok(call("member", "PUT", `/pages/${page.id}/links/task/${team.task}`));
  await ok(call("member", "PUT", `/pages/${page.id}/links/page/${team.page}`));
  await ok(call("member", "PUT", `/tasks/${task.id}/links/page/${team.page}`));
  await ok(call("member", "PUT", `/tasks/${task.id}/blocked-by/${team.task}`));
  await ok(
    call("member", "PUT", `/tasks/${task.id}/parent`, {
      parent: team.task,
      version: (await current(task.id)).version,
    }),
  );
  admin(
    `INSERT INTO app.page_file_usage (page_id, workspace_id, block_id, file_id) VALUES ('${page.id}', '${ws.own}', 'f', '${team.file}');`,
  );

  // The task of the team comes into the private project and gets a place there.
  const shared = await share(
    team.task,
    project,
    (await current(team.task)).version,
  );
  await ok(
    call("member", "PATCH", `/projects/${project}/tasks/${team.task}`, {
      version: Number(
        sql(
          `SELECT version FROM app.task_project WHERE task_id = '${team.task}' AND project_id = '${project}'`,
        ),
      ),
      section: section.id,
    }),
  );
  // Not even its owner sets it, as long as the team has the task.
  expect(
    await status(
      call("member", "PATCH", `/tasks/${team.task}`, {
        version: shared.version,
        customFields: { [field]: "12" },
      }),
    ),
  ).toBe(400);
  // One from the time before is still there.
  admin(
    `INSERT INTO app.field_value (workspace_id, task_id, definition_id, type, text_value) VALUES ('${ws.own}', '${team.task}', '${field}', 'text', '12');`,
  );
  for (const { id, version } of [trashed, purged]) {
    await ok(
      call("member", "DELETE", `/tasks/${id}`, undefined, withVersion(version)),
    );
  }
  admin(`DELETE FROM app.task WHERE id = '${purged.id}';`);
  expect(
    await addProjectMember(actor("member"), project, {
      userId: ids.friend,
      roleId: roleId("project_editor"),
    }),
  ).toEqual({ status: "added" });
}, 240_000);

afterAll(tearDown);

describe("for everybody who is not invited", () => {
  it("every answer is byte for byte the one from before", async () => {
    // Not empty: they see the shared task all along, and the owner may convert the field.
    expect(before.owner!.join("\n")).toContain(team.task);
    expect(before.owner!.join("\n")).toContain('"notConvertible":0');
    const after = await everything();
    for (const n of others) expect(after[n], n).toEqual(before[n]);
  }, 240_000);

  it("a webhook of the project of the team tells nothing", () => {
    expect(deliveries()).toBe(deliveriesBefore);
  });

  it("whatever is in it answers like what never was", async () => {
    forgetRequests();
    const invented = randomUUID();
    const bodies: Record<string, object> = {
      "/projects/?id?": { name: "X", version: 1 },
      "/projects/?id?/tasks": { title: "X" },
      "/tasks/?id?": { title: "X", version: 1 },
      "/tasks/?id?/restore": { version: 1 },
      "/tasks/?id?/comments": { body: "X" },
      "/projects/?id?/file-folders": { name: "X" },
      "/file-folders/?id?": { name: "X", version: 1 },
      "/files/delete": { files: ["?id?"] },
      "/files/restore": { files: ["?id?"] },
      "/files/move": { folders: ["?id?"], projectId: team.project },
      [`/tasks/${team.task}/projects/?id?`]: { version: 1 },
      [`/tasks/${team.task}/projects/${team.project}/move`]: {
        to: "?id?",
        version: 1,
      },
    };
    const same = async (n: Name, method: string, path: string, id: string) => {
      const ask = async (value: string) => {
        const body = method === "GET" ? undefined : bodies[path];
        const response = await call(
          n,
          method,
          path.replace("?id?", value),
          body && JSON.parse(JSON.stringify(body).replace("?id?", value)),
          method === "GET" ? {} : { "If-Match": "1" },
        );
        return `${response.status} ${(await response.text()).replaceAll(value, "?id?")}`;
      };
      const answer = await ask(id);
      expect(answer, `${n} ${method} ${path}`).toBe(await ask(invented));
      expect(answer, `${n} ${method} ${path}`).toMatch(/^4/);
    };
    const reads: [string, string][] = [
      ...readable({ projectId: "?id?" }, "projectId").map(
        (path): [string, string] => [path, project],
      ),
      ...readable({ taskId: "?id?" }, "taskId").flatMap(
        (path): [string, string][] => [
          [path, task.id],
          [path, trashed.id],
          [path, purged.id],
        ],
      ),
      ...readable({ pageId: "?id?" }, "pageId").map(
        (path): [string, string] => [path, page.id],
      ),
      ...readable({ fileId: "?id?" }, "fileId").flatMap(
        (path): [string, string][] => [
          [path, file.id],
          [path, trashedFile.id],
        ],
      ),
      [`/workspaces/${ws.own}/file-entries?folder=?id?`, folder.id],
      [`/tasks/${team.task}/projects/?id?/preview`, project],
    ];
    const writes: [string, string, string][] = [
      ["PATCH", "/projects/?id?", project],
      ["POST", "/projects/?id?/tasks", project],
      ["PATCH", "/tasks/?id?", task.id],
      ["DELETE", "/tasks/?id?", task.id],
      ["POST", "/tasks/?id?/restore", trashed.id],
      ["POST", "/tasks/?id?/comments", task.id],
      ["POST", "/projects/?id?/file-folders", project],
      ["PATCH", "/file-folders/?id?", folder.id],
      ["DELETE", "/file-folders/?id?", folder.id],
      ["POST", "/files/delete", file.id],
      ["POST", "/files/restore", trashedFile.id],
      ["POST", "/files/move", folder.id],
      ["PUT", `/tasks/${team.task}/projects/?id?`, project],
      ["POST", `/tasks/${team.task}/projects/${team.project}/move`, project],
      ["PUT", `/tasks/${team.task}/blocked-by/?id?`, task.id],
      ["DELETE", `/tasks/${team.task}/projects/?id?`, project],
    ];
    await Promise.all(
      others.map(async (n) => {
        for (const [path, id] of reads) await same(n, "GET", path, id);
        for (const [method, path, id] of writes)
          await same(n, method, path, id);
      }),
    );
  }, 240_000);

  it("no list and no search of the interface has it", async () => {
    for (const n of others) {
      const who = actor(n);
      expect(await getProject(who, project), n).toBeNull();
      const lists = JSON.stringify([
        await listProjects(who, ws.own),
        await getWorkspaceProjects(who, ws.own),
        await getProjectChoices(who, ws.own),
        await getSearchChoices(who),
        await listFilePlaces(who, ws.own),
        await listRestoreTargets(who, ws.own),
        await search(who, {
          text: MARK,
          filter: {},
          limit: 10,
          after: null,
          counts: true,
        }).then(({ items }) => items),
      ]);
      expect(lists, n).not.toContain(project);
      expect(lists, n).not.toContain(MARK);
    }
    for (const n of ["member", "friend"] as const) {
      const places = await listFilePlaces(actor(n), ws.own);
      expect(
        places.map(({ id }) => id),
        n,
      ).toContain(project);
    }
  });

  it("the database shows no row of it", () => {
    const rows = [
      `app.project WHERE id = '${project}'`,
      `app.place WHERE area_id IS NOT NULL`,
      `app.place_member WHERE place_id = '${project}'`,
      `app.project_field WHERE project_id = '${project}'`,
      `app.project_section WHERE project_id = '${project}'`,
      `app.task WHERE id = '${task.id}'`,
      `app.visible_task WHERE id = '${task.id}'`,
      `app.task_project WHERE project_id = '${project}'`,
      `app.task_parent WHERE task_id = '${task.id}'`,
      `app.task_dependency WHERE task_id = '${task.id}'`,
      `app.field_value WHERE definition_id = '${field}'`,
      `app.visible_task_value WHERE definition_id = '${field}'`,
      `app.task_history WHERE task_id = '${task.id}'`,
      `app.task_history WHERE task_id = '${team.task}' AND project_id = '${project}'`,
      `app.page WHERE place_id = '${project}'`,
      `app.file WHERE id = '${file.id}'`,
      `app.file_folder WHERE id = '${folder.id}'`,
      `app.change WHERE project_id = '${project}'`,
      `app.search_entry WHERE object_id IN ('${project}', '${task.id}', '${page.id}', '${file.id}')`,
      `app.search_trash_entry WHERE object_id = '${trashed.id}'`,
      `app.purged WHERE id = '${purged.id}'`,
    ];
    const seen = (n: Name) =>
      acting(
        n,
        rows.map((from) => `SELECT EXISTS (SELECT 1 FROM ${from});`).join("\n"),
      ).split("\n");
    for (const n of others) expect(seen(n), n).toEqual(rows.map(() => "f"));
    // The questions are the right ones: whoever has it sees all of them.
    expect(seen("member")).toEqual(rows.map(() => "t"));
    for (const n of others) {
      expect(
        acting(
          n,
          `SELECT app.has_place_permission('${project}', 'project.view'), app.area_owner('${project}') IS NULL,
       app.count_hidden_projects('${team.task}'), app.count_hidden_subtasks('${team.task}'),
       app.count_hidden_dependencies('${team.task}', false), app.count_hidden_links('page', '${team.page}'),
       app.count_hidden_links('task', '${team.task}'), app.count_hidden_file_usages('${team.file}'),
       app.has_other_project('${team.task}', '${team.project}');`,
        ),
        n,
      ).toBe("f|t|0|0|0|0|0|0|f");
    }
  });

  it("nothing reaches the changes of the workspace", async () => {
    for (const n of inside) {
      const text = JSON.stringify(
        await listChanges(actor(n), ws.own, { after: 0, limit: 1000 }),
      );
      for (const { id } of [
        ...[{ id: project }, task, trashed, page],
        ...[folder, file, trashedFile],
      ]) {
        expect(text, n).not.toContain(id);
      }
    }
  });

  it("a shorter trash counts neither its tasks nor its files", () => {
    for (const [table, id] of [
      ["task", trashed.id],
      ["file", trashedFile.id],
    ]) {
      sql(
        `UPDATE app.${table} SET deleted_at = now() - interval '5 days' WHERE id = '${id}'`,
      );
    }
    expect(
      sql(
        `SELECT app.unconfirmed_trash_loss('${ws.own}', 1, NULL, true, NULL)`,
      ),
    ).toBe("0");
    const last = (n: Name) => sql(`SELECT app.last_holder_of('${ids[n]}')`);
    expect(last("member")).toBe(last("colleague"));
  });
});

describe("the owner and the invited", () => {
  it("see what the task has there, but only with access to it in the team", async () => {
    const all = await ok<Doc & { customFields: object; projects: Doc[] }>(
      call("member", "GET", `/tasks/${team.task}?fields=${TASK_FIELDS}`),
    );
    // What only the private project knows of it is hidden from them too.
    expect(all.customFields).toEqual({});
    expect(all).toMatchObject({ incomplete: false, missingFields: [] });
    expect(all.projects.map(({ id }) => id)).toContain(project);
    // Who is invited into the private project alone does not even see that it is there.
    expect(await status(call("friend", "GET", `/tasks/${team.task}`))).toBe(
      404,
    );
    const listed = await (
      await call("friend", "GET", `/projects/${project}/tasks`)
    ).text();
    expect(listed).toContain(task.id);
    expect(listed).not.toContain(team.task);
    const { data } = await ok<{ data: { field: string }[] }>(
      call("member", "GET", `/tasks/${team.task}/history?limit=100`),
    );
    const fields = data.map((entry) => entry.field);
    expect(fields).toEqual(expect.arrayContaining(["projects", "section"]));
    expect(fields).not.toContain(`customFields.${field}`);
  });

  it("follow it in their changes", async () => {
    for (const n of ["member", "friend"] as const) {
      const text = JSON.stringify(
        await listChanges(actor(n), ws.own, { after: 0, limit: 1000 }),
      );
      for (const id of [project, task.id, page.id, folder.id, file.id]) {
        expect(text, n).toContain(id);
      }
    }
  });

  it("miss it in the export of the workspace, like everybody else", async () => {
    forgetRequests();
    type Exported = {
      fields: { id: string }[];
      tasks: {
        id: string;
        projects: { id: string }[];
        customFields: object;
        history: { field: string }[] | null;
      }[];
      fileFolders: object[];
      notIncluded: object;
    };
    for (const n of ["member", "friend", "owner"] as const) {
      const exported = await ok<Exported>(
        call(n, "GET", `/workspaces/${ws.own}/export`),
      );
      const text = JSON.stringify(exported);
      for (const id of [project, section.id, page.id, file.id, MARK]) {
        expect(text, n).not.toContain(id);
      }
      for (const id of [task.id, trashed.id, purged.id, trashedFile.id]) {
        expect(text, n).not.toContain(id);
      }
      expect(exported.fileFolders, n).toEqual([]);
      const shown = exported.tasks.find(({ id }) => id === team.task);
      // Seen in the private project alone, so not part of the export of the invited.
      if (n === "friend") expect(shown).toBeUndefined();
      else {
        expect(shown, n).toMatchObject({ customFields: {} });
        expect(shown!.projects.map(({ id }) => id)).toEqual([team.project]);
        expect(JSON.stringify(shown!.history)).not.toContain(field);
        expect(exported.notIncluded, n).toMatchObject({ projects: 0 });
      }
    }
  }, 60_000);
});

describe("what a project of the team names in it", () => {
  let blocked: Doc;

  it("is without permission, and the same when it goes into the trash", async () => {
    blocked = await ok(
      call("member", "POST", `/projects/${team.project}/tasks`, {
        title: "Wartet",
      }),
      201,
    );
    await ok(
      call("member", "PUT", `/tasks/${blocked.id}/blocked-by/${task.id}`),
    );
    await ok(
      call("member", "PUT", `/tasks/${blocked.id}/links/page/${page.id}`),
    );
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call("owner", "GET", `/workspaces/${ws.own}/changes`),
    );
    const look = async () => [
      await (
        await call(
          "owner",
          "GET",
          `/tasks/${blocked.id}?fields=hiddenDependencies,blocked,version`,
        )
      ).text(),
      acting(
        "owner",
        `SELECT 'links ' || app.count_hidden_links('task', '${blocked.id}');
SELECT 'blocked ' || blocked FROM app.visible_task WHERE id = '${blocked.id}';`,
      ),
      (
        await ok<{ data: object[] }>(
          call(
            "owner",
            "GET",
            `/workspaces/${ws.own}/changes?after=${nextCursor}`,
          ),
        )
      ).data,
    ];
    const isBlocked = async () =>
      (
        await ok<{ blocked: boolean }>(
          call("member", "GET", `/tasks/${blocked.id}?fields=blocked`),
        )
      ).blocked;
    const first = await look();
    expect(first[0]).toContain(
      '"hiddenDependencies":{"blockedBy":1,"blocks":0}',
    );
    expect(first[0]).toContain('"blocked":true');
    expect(first[1]).toBe("links 1\nblocked true");
    expect(first[2]).toEqual([]);
    await ok(
      call(
        "member",
        "DELETE",
        `/tasks/${task.id}`,
        undefined,
        withVersion((await current(task.id)).version),
      ),
    );
    expect(await look()).toEqual(first);
    // Whoever sees the other one knows better.
    expect(await isBlocked()).toBe(false);
    const version = Number(
      sql(`SELECT version FROM app.task WHERE id = '${task.id}'`),
    );
    await ok(call("member", "POST", `/tasks/${task.id}/restore`, { version }));
    expect(await look()).toEqual(first);
    expect(await isBlocked()).toBe(true);
  });
});

describe("the shared task for the team", () => {
  it("cannot leave the project of the team as if it had another one", async () => {
    const { version } = await current(team.task);
    const response = await call(
      "colleague",
      "DELETE",
      `/tasks/${team.task}/projects/${team.project}`,
      undefined,
      withVersion(version),
    );
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("in no other project");
  });

  it("goes into the trash without a word about the other project, and comes back", async () => {
    const { version } = await current(team.task);
    const deleted = await ok(
      call(
        "colleague",
        "DELETE",
        `/tasks/${team.task}`,
        undefined,
        withVersion(version),
      ),
    );
    expect(JSON.stringify(deleted)).not.toContain(task.id);
    expect(deleted).toMatchObject({ subtree: { affected: [], hidden: 0 } });
    // What is below it in the private project stays where it is.
    expect(await status(call("member", "GET", `/tasks/${task.id}`))).toBe(200);
    const { items } = await search(actor("colleague"), {
      text: "",
      filter: { deleted: true },
      limit: 10,
      after: null,
      counts: true,
    });
    expect(items).toHaveLength(1);
    expect(JSON.stringify(items)).not.toContain('"hiddenPlaces":1');
    await ok(
      call("colleague", "POST", `/tasks/${team.task}/restore`, {
        version: Number(
          sql(`SELECT version FROM app.task WHERE id = '${team.task}'`),
        ),
      }),
    );
    expect(
      (await current(team.task)).projects as { id: string }[],
    ).toHaveLength(2);
  });

  it("leaves the private project again unnoticed", async () => {
    const look = async () => {
      forgetRequests();
      return Promise.all(
        [
          `/tasks/${team.task}?fields=${TASK_FIELDS}`,
          `/tasks/${team.task}/history?limit=100`,
          `/tasks/${team.task}/versions?limit=100`,
        ].map(async (path) => (await call("owner", "GET", path)).text()),
      );
    };
    const first = await look();
    const { version } = await current(team.task);
    const cursor = await ok<{ nextCursor: string }>(
      call("owner", "GET", `/workspaces/${ws.own}/changes`),
    );
    const sent = deliveries();
    await ok(
      call(
        "member",
        "DELETE",
        `/tasks/${team.task}/projects/${project}?scope=task`,
        undefined,
        withVersion(version),
      ),
    );
    expect(await look()).toEqual(first);
    expect((await current(team.task)).version).toBe(version);
    expect(deliveries()).toBe(sent);
    expect(
      await ok(
        call(
          "owner",
          "GET",
          `/workspaces/${ws.own}/changes?after=${cursor.nextCursor}`,
        ),
      ),
    ).toMatchObject({ data: [] });
    // Whoever still sees it is told that it is there.
    const mine = await listChanges(actor("member"), ws.own, {
      after: 0,
      limit: 1000,
    });
    if (mine.status !== "ok") throw new Error(mine.status);
    expect(
      mine.items
        .filter(({ id, type }) => type === "task" && id === team.task)
        .at(-1),
    ).toMatchObject({ kind: "upsert", projectId: team.project });
  });
});
