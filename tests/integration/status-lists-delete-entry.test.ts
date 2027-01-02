import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  deleteCatalogEntry,
  previewEntryDeletion,
  type EntryDeletion,
} from "@/lib/catalogs/delete-entry";
import { editForProject } from "@/lib/catalogs/edit-for-project";
import { listNamedHistory } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import { workflowOfRule } from "@/lib/automations/as-workflow";
import {
  changeWorkflow,
  createWorkflow,
  deleteWorkflow,
  publishWorkflow,
  type WorkflowState,
} from "@/lib/workflows/operations";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  setUp,
  sql,
  tearDown,
  tokens,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import {
  assign,
  entry,
  first,
  give,
  newLists,
  newProject,
  newTask,
  share,
  usedBy,
  versionOf,
  withOwnLists,
} from "./status-lists-data";
import { baseUrl } from "./stack";

// Deleting a single status or type. The admin manages the catalogs with a second factor and sees no project, the member
// manages the projects here and the colleague edits them. The lists hold Idee, Live (of the checkbox), Erledigt and
// Verworfen, and Kampagne and Fehler.

vi.mock("@/lib/db", async () => import("./psql-db"));

beforeAll(() => {
  vi.stubEnv("PUBLIC_URL", new URL(baseUrl).origin);
  vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
  setUp();
  admin(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.admin}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.admin}';`);
  // What a token may do is fixed once it exists, and the member writes rules here.
  const { hash, displayPrefix } = tokens.member;
  admin(`DELETE FROM app.api_token WHERE user_id = '${ids.member}';
INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_automate) VALUES
  ('${ids.member}', 'Regeln', '${hash}', '${displayPrefix}', true);`);
});
afterAll(tearDown);

type Catalog = "statuses" | "task-types";
const KIND = { statuses: "status", "task-types": "type" } as const;

/** A project with lists of the workspace, and a status beside Idee that the list can do without. */
function start() {
  const shared = newLists();
  const project = newProject("Hier");
  assign(project, shared);
  return { shared, project, review: addStatus(shared.status, "Review") };
}
function addStatus(list: string, name: string, category = "open"): string {
  const id = randomUUID();
  admin(`INSERT INTO app.task_status (id, workspace_id, list_id, name, position, category)
  VALUES ('${id}', '${ws.own}', '${list}', '${name}', 110, '${category}');`);
  return id;
}
const remove = (
  n: Name,
  entryId: string,
  deletion: Partial<EntryDeletion> = {},
  catalog: Catalog = "statuses",
) =>
  deleteCatalogEntry(actor(n), ws.own, catalog, entryId, {
    version: Number(versionOf(`task_${KIND[catalog]}`, entryId) || 1),
    ...deletion,
  });
const preview = async (
  n: Name,
  entryId: string,
  catalog: Catalog = "statuses",
) => {
  const found = await previewEntryDeletion(
    ...([actor(n), ws.own, catalog, entryId] as const),
  );
  if (found.status !== "ok") return found.status;
  const { tasks, replacements } = found.preview;
  return [tasks, ...replacements.map(({ name }) => name)];
};
const put = (task: Doc, status: string) =>
  sql(`UPDATE app.task SET status_id = '${status}' WHERE id = '${task.id}'`);
const toTrash = (task: Doc) =>
  ok(
    call("member", "DELETE", `/tasks/${task.id}`, undefined, {
      "If-Match": versionOf("task", task.id),
    }),
  );
/** Names of the status and type of the task. */
const valuesOf = (task: Doc) =>
  sql(`SELECT s.name || '|' || COALESCE(y.name, '-') FROM app.task t
  JOIN app.task_status s ON s.id = t.status_id LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${task.id}'`);
/** Whether it is still there, and active. */
const stateOf = (entryId: string, kind: "status" | "type" = "status") =>
  sql(
    `SELECT COALESCE((SELECT active::text FROM app.task_${kind} WHERE id = '${entryId}'), 'gone')`,
  );
/** The last change of the field in words, as the account reads it. */
async function told(n: Name, task: Doc, field = "status") {
  const page = await listNamedHistory(actor(n), task.id, {
    ...{ descending: true, limit: 50, after: null },
  });
  if (page.status !== "ok") return page.status;
  const line = page.items.find((item) => item.field === field);
  const name = (id: unknown) =>
    id === null ? "-" : (page.names[String(id)] ?? "?");
  return line && `${name(line.oldValue)} > ${name(line.newValue)}`;
}
const lastRun = () => sql("SELECT count(*) FROM app.automation_run");

describe("a status that no task has", () => {
  it("is gone, and the audit log and the others hear of it", async () => {
    const { review } = start();
    const path = `/workspaces/${ws.own}/changes`;
    const { nextCursor } = await ok<{ nextCursor: string }>(
      call("colleague", "GET", path),
    );
    const last = sql("SELECT COALESCE(max(id), 0) FROM app.audit_entry");
    expect(await preview("admin", review)).toEqual([0, "Idee"]);
    expect(await remove("admin", review)).toEqual({ status: "deleted" });
    expect(stateOf(review)).toBe("gone");
    const { data } = await ok<{
      data: { type: string; kind: string; id: string }[];
    }>(call("colleague", "GET", `${path}?limit=100&after=${nextCursor}`));
    expect(data.map(({ type, kind, id }) => [type, kind, id])).toEqual([
      ["task_status", "delete", review],
    ]);
    expect(
      sql(`SELECT string_agg(e.object_kind || ' ' || i.title, ',') FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
            WHERE e.workspace_id = '${ws.own}' AND e.id > ${last}`),
    ).toBe("task_status Review");
    expect(await remove("admin", review)).toEqual({ status: "not_found" });
  });

  it("stays while a rule or an import that is not done names it", async () => {
    const { shared, project, review } = start();
    await ok(
      call("member", "POST", `/projects/${project}/automations`, {
        trigger: { type: "task.status_changed", value: review },
        action: { type: "set_field", field: "priority", value: "high" },
      }),
      201,
    );
    expect(await remove("admin", review)).toMatchObject({
      ...{ status: "deactivated", entry: { id: review, active: false } },
    });

    const load = randomUUID();
    const named = addStatus(shared.status, "Geladen");
    admin(`INSERT INTO app.task_import (id, workspace_id, project_id, created_by, source, format_version, task_count, comment_count, status, mapping)
  VALUES ('${load}', '${ws.own}', '${project}', '${ids.member}', 'alt', 1, 1, 0, 'previewed',
          '[{"kind": "status", "field": null, "source": "x", "target": "${named}"}]');`);
    expect((await remove("admin", named)).status).toBe("deactivated");
    admin(
      `UPDATE app.task_import SET status = 'executed', expires_at = NULL WHERE id = '${load}';`,
    );
    expect((await remove("admin", named)).status).toBe("deleted");
  });

  it("stays while a workflow names it, as a draft, published or in the trash, but not for what was published before", async () => {
    const { shared, project } = start();
    const place = { kind: "project", id: project } as const;
    const member = actor("member");
    const naming = (value: string) =>
      workflowOfRule({
        trigger: { type: "task.status_changed", value },
        action: { type: "set_field", field: "priority", value: "high" },
      });
    const done = async (
      result: Promise<{ status: string; workflow?: WorkflowState }>,
    ) => {
      const answer = await result;
      if (!answer.workflow) throw new Error(JSON.stringify(answer));
      return answer.workflow;
    };
    const publish = ({ id, version }: WorkflowState) =>
      done(publishWorkflow(member, place, id, version));
    const names = ["Entwurf", "Gilt", "Galt", "Weggelegt"];
    const [drafted, valid, former, trashed] = names.map((name) =>
      addStatus(shared.status, name),
    ) as [string, string, string, string];
    const draft = (value: string) =>
      done(createWorkflow(member, place, { document: naming(value) }));
    const first = await publish(await draft(former));
    const second = await publish(
      await done(
        changeWorkflow(member, place, first.id, {
          ...{ document: naming(valid), version: first.version },
        }),
      ),
    );
    await done(
      changeWorkflow(member, place, second.id, {
        ...{ document: naming(drafted), version: second.version },
      }),
    );
    const away = await draft(trashed);
    expect(
      await deleteWorkflow(member, place, away.id, away.version),
    ).toMatchObject({ status: "deleted" });

    for (const one of [drafted, valid, trashed]) {
      expect((await remove("admin", one)).status).toBe("deactivated");
    }
    expect((await remove("admin", former)).status).toBe("deleted");
  });
});

describe("a status that tasks have", () => {
  it("gives way to another one everywhere, also in the trash and in a hidden project", async () => {
    const { shared, project, review } = start();
    const hidden = newProject("Verborgen", { owner: "project_manager" });
    assign(hidden, shared);
    const [task, trashed, other] = [
      await newTask(project),
      await newTask(project),
      await newTask(project),
    ];
    const secret = await ok(
      call("owner", "POST", `/projects/${hidden}/tasks`, { title: "Geheim" }),
      201,
    );
    for (const one of [task, trashed, secret]) put(one, review);
    await toTrash(trashed);
    const idea = entry("status", shared.status, "Idee");
    // A rule that would follow if this were a change like any other.
    await ok(
      call("member", "POST", `/projects/${project}/automations`, {
        trigger: { type: "task.status_changed", value: idea },
        action: { type: "set_field", field: "priority", value: "high" },
      }),
      201,
    );
    const view = await ok(
      call("member", "POST", `/projects/${project}/views`, {
        ...{ name: "Offen", presentation: "list" },
        options: { filters: { status: [review, idea], typ: ["ohne"] } },
      }),
      201,
    );
    const all = await ok(
      call("member", "POST", `/workspaces/${ws.own}/task-views`, {
        ...{ name: "Überall", options: { status: `${idea},${review}` } },
      }),
      201,
    );
    const versions = [task, trashed, secret, other].map(({ id }) =>
      Number(versionOf("task", id)),
    );
    const runs = lastRun();

    expect(await preview("admin", review)).toEqual([3, "Idee"]);
    expect(await remove("admin", review, { replaceWith: idea })).toEqual({
      status: "deleted",
    });
    expect([task, trashed, secret].map(valuesOf)).toEqual(
      Array(3).fill("Idee|-"),
    );
    expect(
      [task, trashed, secret, other].map(({ id }) =>
        Number(versionOf("task", id)),
      ),
    ).toEqual([...versions.slice(0, 3).map((it) => it + 1), versions[3]]);
    expect(await told("colleague", task)).toBe("Review > Idee");
    expect(await told("owner", secret)).toBe("Review > Idee");
    expect(lastRun()).toBe(runs);
    expect(
      await ok(call("member", "GET", `/projects/${project}/views/${view.id}`)),
    ).toMatchObject({
      options: { filters: { status: [idea], typ: ["ohne"] } },
    });
    expect(
      await ok(
        call("member", "GET", `/workspaces/${ws.own}/task-views/${all.id}`),
      ),
    ).toMatchObject({ options: { status: idea } });
  });

  it("stays at them without a replacement, and a view goes on naming it", async () => {
    const { project, review } = start();
    const task = await newTask(project);
    put(task, review);
    const view = await ok(
      call("member", "POST", `/projects/${project}/views`, {
        ...{ name: "Offen", presentation: "list" },
        options: { filters: { status: [review] } },
      }),
      201,
    );
    const version = versionOf("task", task.id);
    expect(await remove("admin", review)).toMatchObject({
      status: "deactivated",
      entry: { name: "Review", active: false, version: 2 },
    });
    expect(valuesOf(task)).toBe("Review|-");
    expect(versionOf("task", task.id)).toBe(version);
    expect(
      await ok(call("member", "GET", `/projects/${project}/views/${view.id}`)),
    ).toMatchObject({ options: { filters: { status: [review] } } });
    const refused = await call("member", "PATCH", `/tasks/${task.id}`, {
      ...{ version: Number(version), status: review, title: "Anders" },
    });
    expect(refused.status).toBeLessThan(500);
    expect(valuesOf(task)).toBe("Review|-");
  });

  it("is only deactivated when a rule names it, also with a replacement", async () => {
    const { shared, project, review } = start();
    const task = await newTask(project);
    put(task, review);
    await ok(
      call("member", "POST", `/projects/${project}/automations`, {
        trigger: { type: "task.created" },
        action: { type: "set_field", field: "status", value: review },
      }),
      201,
    );
    expect(
      await remove("admin", review, {
        replaceWith: entry("status", shared.status, "Idee"),
      }),
    ).toMatchObject({ status: "deactivated", entry: { active: false } });
    expect(valuesOf(task)).toBe("Idee|-");
  });

  it("takes no other replacement than an active one of its list and category", async () => {
    const { shared, project, review } = start();
    const task = await newTask(project);
    put(task, review);
    const inactive = addStatus(shared.status, "Alt");
    admin(
      `UPDATE app.task_status SET active = false WHERE id = '${inactive}';`,
    );
    const own = withOwnLists(newProject("Anderes"));
    for (const replaceWith of [
      entry("status", shared.status, "Live"),
      entry("status", first().status, "Offen"),
      entry("status", own.status, "Idee"),
      ...[inactive, review, randomUUID(), "x", null],
    ]) {
      expect(
        await remove("admin", review, { replaceWith }),
        String(replaceWith),
      ).toEqual({ status: "invalid_replacement" });
    }
    // Not even the last one of its category becomes a done one.
    const discarded = entry("status", shared.status, "Verworfen");
    expect(await preview("admin", discarded)).toEqual([0]);
    expect(stateOf(review)).toBe("true");
    expect(valuesOf(task)).toBe("Review|-");
  });

  it("loses no task that gets it meanwhile", async () => {
    const { shared, project, review } = start();
    const tasks: Doc[] = [];
    for (let i = 0; i < 6; i++) tasks.push(await newTask(project));
    const answers = await Promise.all([
      ...tasks.map(({ id, version }) =>
        call("member", "PATCH", `/tasks/${id}`, { version, status: review }),
      ),
      call(
        "admin",
        "DELETE",
        `/workspaces/${ws.own}/catalogs/statuses/${review}?replaceWith=${entry("status", shared.status, "Idee")}`,
        undefined,
        { "If-Match": "1" },
      ),
    ]);
    expect(
      answers.map(({ status }) => status).filter((it) => it >= 500),
    ).toEqual([]);
    expect(answers.at(-1)!.status).toBe(200);
    expect(stateOf(review)).toBe("gone");
    expect(tasks.map(valuesOf)).toEqual(Array(6).fill("Idee|-"));
  });

  it("gives way at thousands of tasks at once", async () => {
    const { shared, project, review } = start();
    const count = 5_000;
    admin(`WITH new AS (SELECT gen_random_uuid() AS id FROM generate_series(1, ${count})),
  placed AS (INSERT INTO app.task_project (task_id, project_id, workspace_id) SELECT id, '${project}', '${ws.own}' FROM new)
INSERT INTO app.task (id, workspace_id, title, status_id) SELECT id, '${ws.own}', 'Eine von vielen', '${review}' FROM new;`);
    const since = performance.now();
    const replaceWith = entry("status", shared.status, "Idee");
    expect((await remove("admin", review, { replaceWith })).status).toBe(
      "deleted",
    );
    expect(performance.now() - since).toBeLessThan(20_000);
    expect(
      sql(`SELECT count(*) FILTER (WHERE t.status_id = '${replaceWith}' AND t.version = 2) FROM app.task_project tp
             JOIN app.task t ON t.id = tp.task_id WHERE tp.project_id = '${project}'`),
    ).toBe(String(count));
  }, 90_000);
});

describe("what a list needs", () => {
  it("stays: the last open status and the one of the checkbox", async () => {
    const { shared, review } = start();
    const [idea, live] = ["Idee", "Live"].map((name) =>
      entry("status", shared.status, name),
    ) as [string, string];
    expect(await remove("admin", live)).toEqual({ status: "default_done" });
    expect(await preview("admin", live)).toBe("default_done");
    expect((await remove("admin", idea)).status).toBe("deleted");
    expect(await remove("admin", review)).toEqual({ status: "last_open" });
    expect(await preview("admin", review)).toBe("last_open");
    // The database keeps to it as well.
    for (const id of [live, review]) {
      expect(
        acting(
          "admin",
          `SELECT deleted FROM app.delete_catalog_entry('status', '${id}', false, NULL);`,
        ),
      ).toContain("the list needs this status");
    }
  });
});

describe("a type", () => {
  it("gives way to another one or to none, or stays", async () => {
    const { shared, project } = start();
    const [campaign, bug] = ["Kampagne", "Fehler"].map((name) =>
      entry("type", shared.type, name),
    ) as [string, string];
    const task = await newTask(project);
    give(task, shared, "Idee", "Kampagne");
    expect(await preview("admin", campaign, "task-types")).toEqual([
      ...[1, "Fehler"],
    ]);
    expect(await remove("admin", campaign, {}, "task-types")).toMatchObject({
      ...{ status: "deactivated", entry: { active: false } },
    });
    expect(valuesOf(task)).toBe("Idee|Kampagne");
    expect(
      await remove("admin", campaign, { replaceWith: bug }, "task-types"),
    ).toEqual({ status: "deleted" });
    expect(valuesOf(task)).toBe("Idee|Fehler");
    expect(await told("colleague", task, "type")).toBe("Kampagne > Fehler");

    const path = `/workspaces/${ws.own}/catalogs/task-types/${bug}?replaceWith=none`;
    expect(
      await ok(
        call("admin", "DELETE", path, undefined, {
          "If-Match": versionOf("task_type", bug),
        }),
      ),
    ).toEqual({ deleted: true, version: null });
    expect(valuesOf(task)).toBe("Idee|-");
    expect(await told("colleague", task, "type")).toBe("Fehler > -");
  });
});

describe("the history of a task", () => {
  it("also names what went with its whole list, and only to who sees its project", async () => {
    const project = newProject("Mit eigener Liste", {
      member: "project_manager",
    });
    const seen = newProject("Sichtbar");
    const own = withOwnLists(project);
    const review = addStatus(own.status, "Intern");
    const task = await newTask(project);
    put(task, review);
    await ok(
      call("member", "PATCH", `/tasks/${task.id}`, {
        version: Number(versionOf("task", task.id)),
        status: entry("status", own.status, "Idee"),
      }),
    );
    await share(task, seen);
    await ok(
      call(
        "member",
        "PATCH",
        `/projects/${project}/catalogs`,
        { statusListId: first().status },
        { "If-Match": versionOf("project", project) },
      ),
    );
    const before = await told("member", task);
    await ok(
      call(
        "member",
        "DELETE",
        `/workspaces/${ws.own}/catalogs/statuses/lists/${own.status}`,
        undefined,
        { "If-Match": versionOf("status_list", own.status) },
      ),
      204,
    );
    expect(before).toBe("Idee > Offen");
    expect(await told("member", task)).toBe(before);
    const names = (n: Name) =>
      acting(
        n,
        `SELECT string_agg(name, ',' ORDER BY name) FROM app.deleted_catalog_entry WHERE project_id = '${project}';`,
      );
    expect(names("member")).toContain("Erledigt,Idee,Intern,Live,Verworfen");
    // Its list applies to a task that the colleague sees, but not to one of the guest.
    expect(names("colleague")).toContain("Intern");
    for (const n of ["guest", "admin", "outsider"] as const) {
      expect(names(n)).not.toContain("Intern");
    }
    // Only the functions write there.
    expect(acting("admin", "DELETE FROM app.deleted_catalog_entry;")).toContain(
      "permission denied",
    );

    // Nothing stays of a project that is deleted for good.
    admin(`DELETE FROM app.task WHERE id = '${task.id}';
DELETE FROM app.project WHERE id = '${project}';`);
    expect(
      sql(
        `SELECT count(*) FROM app.deleted_catalog_entry WHERE project_id = '${project}'`,
      ),
    ).toBe("0");
  });
});

describe("for one project alone", () => {
  const forProject = (
    project: string,
    listId: string,
    entryId: string,
    replaceWith?: string | null,
  ) =>
    editForProject(actor("member"), project, "statuses", {
      ...{ listId, edit: { entryId, deletion: { version: 1, replaceWith } } },
    });
  const listOf = (project: string) => usedBy(project).split(" ")[0]!;
  const namesOf = (list: string) =>
    sql(
      `SELECT string_agg(name || CASE WHEN active THEN '' ELSE '-' END, ',' ORDER BY position) FROM app.task_status WHERE list_id = '${list}'`,
    );

  it("takes it out of a copy, and the others keep it", async () => {
    const { shared, project, review } = start();
    const other = newProject("Daneben");
    assign(other, shared);
    const [task, beside] = [await newTask(project), await newTask(other)];
    for (const one of [task, beside]) put(one, review);
    const counted = await previewEntryDeletion(
      ...([actor("member"), ws.own, "statuses", review, project] as const),
    );
    expect(counted).toMatchObject({ status: "ok", preview: { tasks: 1 } });
    expect(
      await forProject(
        ...([project, shared.status, review] as const),
        entry("status", shared.status, "Idee"),
      ),
    ).toEqual({ status: "deleted" });
    expect(namesOf(listOf(project))).toBe("Idee,Live,Erledigt,Verworfen");
    expect(valuesOf(task)).toBe("Idee|-");
    expect(await told("colleague", task)).toBe("Review > Idee");
    expect(namesOf(shared.status)).toBe("Idee,Live,Erledigt,Verworfen,Review");
    expect(valuesOf(beside)).toBe("Review|-");
  });

  it("keeps it in the copy without a replacement, and leaves no copy when refused", async () => {
    const { shared, project, review } = start();
    const task = await newTask(project);
    put(task, review);
    for (const [entryId, replaceWith, status] of [
      [entry("status", shared.status, "Live"), undefined, "default_done"],
      [review, entry("status", first().status, "Offen"), "invalid_replacement"],
      [review, null, "invalid_replacement"],
    ] as const) {
      expect(
        (await forProject(project, shared.status, entryId, replaceWith)).status,
      ).toBe(status);
    }
    expect(listOf(project)).toBe(shared.status);
    expect((await forProject(project, shared.status, review)).status).toBe(
      "deactivated",
    );
    expect(namesOf(listOf(project))).toBe(
      "Idee,Live,Erledigt,Verworfen,Review-",
    );
    expect(valuesOf(task)).toBe("Review|-");
    expect(namesOf(shared.status)).toContain("Review");
  });
});

describe("the right to delete", () => {
  it("is that to change the entry", async () => {
    const { review } = start();
    for (const [n, status] of [
      ["member", "forbidden"],
      ["guest", "forbidden"],
      ["owner", "totp_required"],
      ["outsider", "not_found"],
    ] as const) {
      expect(await remove(n, review), n).toEqual({ status });
      expect(await preview(n, review), n).toBe(status);
    }
    const project = newProject("Eigen");
    const own = addStatus(withOwnLists(project).status, "Review");
    expect(await remove("colleague", own)).toEqual({ status: "forbidden" });
    // The admin does not see the project, and so neither its statuses.
    expect(await remove("admin", own)).toEqual({ status: "not_found" });
    expect((await remove("member", own)).status).toBe("deleted");
    for (const id of [review, own]) {
      expect(
        acting(
          "colleague",
          `SELECT deleted FROM app.delete_catalog_entry('status', '${id}', false, NULL);`,
        ),
      ).toContain("no permission");
    }
    expect(stateOf(review)).toBe("true");
  });

  it("is refused to a token without it, and the API says what it did", async () => {
    const { shared, project, review } = start();
    const path = `/workspaces/${ws.own}/catalogs/statuses`;
    const drop = (
      who: Parameters<typeof call>[0],
      entryId: string,
      query = "",
      version = versionOf("task_status", entryId),
    ) =>
      call(who, "DELETE", `${path}/${entryId}${query}`, undefined, {
        "If-Match": version,
      });
    const refused = async (answer: Promise<Response>, status: number) => {
      const { error } = await ok<{ error: { code: string; field?: string } }>(
        answer,
        status,
      );
      return [error.code, error.field].filter(Boolean).join(" ");
    };
    const value = createApiTokenValue();
    admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, can_delete)
  VALUES ('${ids.admin}', 'Ohne Löschen', '${value.hash}', '${value.displayPrefix}', false);`);
    expect(await refused(drop({ token: value.token }, review), 403)).toBe(
      "token_right_missing",
    );
    expect(await refused(drop("member", review), 403)).toBe("forbidden");
    expect(await refused(drop("admin", review, "", "7"), 409)).toBe(
      "version_conflict version",
    );
    expect(await refused(drop("admin", review, "?replaceWith=none"), 400)).toBe(
      "invalid_request replaceWith",
    );
    expect(
      await refused(drop("admin", review, `?replaceWith=${randomUUID()}`), 400),
    ).toBe("invalid_request replaceWith");
    expect(
      await refused(drop("admin", entry("status", shared.status, "Live")), 409),
    ).toBe("conflict entryId");

    const task = await newTask(project);
    put(task, review);
    expect(await ok(drop("admin", review))).toEqual({
      ...{ deleted: false, version: 2 },
    });
    const idea = entry("status", shared.status, "Idee");
    expect(await ok(drop("admin", review, `?replaceWith=${idea}`))).toEqual({
      deleted: true,
      version: null,
    });
    expect(await refused(drop("admin", idea), 409)).toBe("conflict entryId");
    expect(await refused(drop("admin", randomUUID(), "", "1"), 404)).toBe(
      "not_found",
    );
    // Labels and the statuses of projects are only deactivated.
    for (const catalog of ["labels", "project-statuses"]) {
      expect(
        await refused(
          call(
            "admin",
            "DELETE",
            `/workspaces/${ws.own}/catalogs/${catalog}/${randomUUID()}`,
            undefined,
            { "If-Match": "1" },
          ),
          404,
        ),
      ).toBe("not_found");
    }
  });
});
