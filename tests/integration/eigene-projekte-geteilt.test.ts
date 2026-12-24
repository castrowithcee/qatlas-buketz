import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listChanges } from "@/lib/sync";
import {
  getTask,
  getTaskView,
  listTasksPage,
  listWorkspaceTasksPage,
  moveTaskToProject,
  previewProjectMove,
  previewSharing,
  removeTaskFromProject,
} from "@/lib/tasks";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setUp,
  sql,
  status,
  tearDown,
  team,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";

// Two members of the team have the same task in a project of their own each: neither learns anything of
// the other one, and nobody gets the task or a value of it from the other one's project. The operations
// run against the runtime role through psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

const HIDDEN_TEXT = "Tresorcode";
const field = randomUUID();
const owners = ["member", "colleague"] as const;
const own = {} as Record<(typeof owners)[number], string>;

const versionOf = (id: string) =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${id}'`));
const projectsOf = (id: string) =>
  sql(
    `SELECT string_agg(project_id::text, ',' ORDER BY project_id) FROM app.task_project WHERE task_id = '${id}'`,
  ).split(",");
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
const newTask = (where: string, title: string, more: object = {}) =>
  ok(
    call("member", "POST", `/projects/${where}/tasks`, { title, ...more }),
    201,
  );
const share = (n: Name, id: string, into: string) =>
  ok(
    call(n, "PUT", `/tasks/${id}/projects/${into}`, { version: versionOf(id) }),
  );
const leave = (n: Name, id: string, from: string) =>
  call(n, "DELETE", `/tasks/${id}/projects/${from}`, undefined, {
    "If-Match": String(versionOf(id)),
  });
const valueOf = async (n: Name, id: string) => {
  const { customFields } = await ok<{ customFields: Record<string, unknown> }>(
    call(n, "GET", `/tasks/${id}?fields=customFields`),
  );
  return customFields[field] ?? null;
};
async function told(n: Name, after: number, id: string) {
  const changes = await listChanges(actor(n), ws.own, { after, limit: 1000 });
  if (changes.status !== "ok") throw new Error(changes.status);
  return changes.items
    .filter((change) => change.id === id)
    .map(({ kind, projectId, version }) => ({ kind, projectId, version }));
}
const withoutProject = () =>
  sql(
    `SELECT count(*) FROM app.task t WHERE t.workspace_id = '${ws.own}' AND NOT EXISTS (SELECT 1 FROM app.task_project tp WHERE tp.task_id = t.id)`,
  );

beforeAll(async () => {
  setUp();
  admin(
    `INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES ('${field}', '${ws.own}', 'Kennwort', 'text');`,
  );
  for (const n of owners) {
    own[n] = (
      await ok(
        call(n, "POST", `/workspaces/${ws.own}/projects`, {
          name: `Eigenes ${n}`,
          personal: true,
        }),
        201,
      )
    ).id;
    await ok(
      call(n, "POST", `/projects/${own[n]}/fields`, {
        fieldId: field,
        target: "task",
        required: true,
      }),
      201,
    );
  }
}, 120_000);

afterAll(tearDown);

describe("a value that only projects in personal areas use", () => {
  let task: Doc;

  beforeAll(async () => {
    task = await newTask(own.member, "Beide", {
      customFields: { [field]: HIDDEN_TEXT },
    });
    expect(await valueOf("member", task.id)).toBe(HIDDEN_TEXT);
    await share("member", task.id, team.project);
    await share("colleague", task.id, own.colleague);
  });

  it("is hidden from everybody while the team has the task", async () => {
    for (const n of [...owners, "owner"] as const) {
      expect(await valueOf(n, task.id), n).toBeNull();
      expect(
        await getTask(actor(n), task.id, ["customFields", "incomplete"]),
        n,
      ).toEqual({ customFields: {}, incomplete: false });
      expect(
        await ok(call(n, "GET", `/tasks/${task.id}?fields=missingFields`)),
      ).toEqual({ missingFields: [] });
      expect(
        acting(
          n,
          `SELECT count(*) FROM app.field_value WHERE task_id = '${task.id}';
SELECT count(*) FROM app.visible_task_value WHERE task_id = '${task.id}';`,
        ),
        n,
      ).toBe("0\n0");
      const text = await (
        await call(n, "GET", `/workspaces/${ws.own}/export`)
      ).text();
      expect(text, n).not.toContain(HIDDEN_TEXT);
    }
    expect(
      sql(
        `SELECT text_value FROM app.field_value WHERE task_id = '${task.id}'`,
      ),
    ).toBe(HIDDEN_TEXT);
  }, 60_000);

  it("is found by no filter and orders nothing", async () => {
    for (const n of owners) {
      const page = {
        filter: { customFields: { [field]: [HIDDEN_TEXT] } },
        sort: { fieldId: field },
        descending: false,
        limit: 50,
        after: null,
        fields: ["id"] as const,
      };
      for (const listed of [
        await listTasksPage(actor(n), own[n], page),
        await listWorkspaceTasksPage(actor(n), ws.own, page),
      ]) {
        expect(listed, n).toMatchObject({ status: "ok", items: [] });
      }
      // A required field of such a project does not count either.
      for (const path of [`projects/${own[n]}`, `workspaces/${ws.own}`]) {
        const { data } = await ok<{ data: Doc[] }>(
          call(n, "GET", `/${path}/tasks?incomplete=true&limit=100`),
        );
        expect(data.map(({ id }) => id)).not.toContain(task.id);
      }
    }
  });

  it("cannot be set by either, and is no field of the task on its page", async () => {
    const [from, version] = [position(), versionOf(task.id)];
    for (const n of owners) {
      const response = await call(n, "PATCH", `/tasks/${task.id}`, {
        version,
        customFields: { [field]: "anders" },
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: {
          field: `customFields.${field}`,
          message: "Not a field of the tasks in a project of this task.",
        },
      });
      expect(await getTaskView(actor(n), own[n], task.id)).toMatchObject({
        hiddenFields: [field],
      });
      const listed = await listTasksPage(actor(n), own[n], {
        filter: {},
        sort: "position",
        descending: false,
        limit: 50,
        after: null,
        fields: ["id", "hiddenFields"],
      });
      expect(listed).toMatchObject({
        items: [{ id: task.id, hiddenFields: [field] }],
      });
    }
    expect(versionOf(task.id)).toBe(version);
    for (const n of [...owners, "owner"] as const) {
      expect(await told(n, from, task.id), n).toEqual([]);
    }
  });

  it("is not reached by who takes the task into their own project", async () => {
    const from = position();
    const move = { from: team.project, to: own.colleague };
    const preview = await previewProjectMove(actor("colleague"), task.id, move);
    expect(preview).toMatchObject({ status: "ok", personalAndTeam: true });
    const moved = await moveTaskToProject(actor("colleague"), task.id, {
      ...move,
      version: versionOf(task.id),
    });
    // Nothing tells the colleague of the other project.
    expect(JSON.stringify([preview, moved])).not.toContain(own.member);
    expect(moved).toMatchObject({
      status: "moved",
      task: {
        projects: [{ id: own.colleague }],
        hiddenProjects: 0,
        customFields: {},
      },
    });
    expect(projectsOf(task.id)).toEqual([own.colleague]);
    expect(withoutProject()).toBe("0");

    expect(await status(call("member", "GET", `/tasks/${task.id}`))).toBe(404);
    expect(await getTask(actor("member"), task.id)).toBeNull();
    expect(await told("member", from, task.id)).toContainEqual({
      kind: "delete",
      projectId: own.member,
      version: null,
    });
    const heard = await told("colleague", from, task.id);
    expect(JSON.stringify(heard)).not.toContain(own.member);

    expect(await valueOf("colleague", task.id)).toBeNull();
    // The one of the colleague takes its place, and nothing refuses.
    await ok(
      call("colleague", "PATCH", `/tasks/${task.id}`, {
        version: versionOf(task.id),
        customFields: { [field]: "Meins" },
      }),
    );
    expect(await valueOf("colleague", task.id)).toBe("Meins");
  });

  it("shows again when the task leaves the team", async () => {
    const back = await newTask(own.member, "Zurück", {
      customFields: { [field]: HIDDEN_TEXT },
    });
    const { version } = back;
    // Out of its own project and back again it is not lost either.
    const into = await moveTaskToProject(actor("member"), back.id, {
      from: own.member,
      to: team.project,
      version,
    });
    if (into.status !== "moved") throw new Error(into.status);
    expect(await valueOf("member", back.id)).toBeNull();
    const undone = await moveTaskToProject(actor("member"), back.id, into.undo);
    expect(undone).toMatchObject({ status: "moved" });
    expect(await valueOf("member", back.id)).toBe(HIDDEN_TEXT);

    await share("member", back.id, team.project);
    expect(await valueOf("member", back.id)).toBeNull();
    await ok(leave("member", back.id, team.project));
    expect(await valueOf("member", back.id)).toBe(HIDDEN_TEXT);
  });
});

describe("a task that somebody else takes out of the team", () => {
  it("restored in their own project it leaves the one of the other", async () => {
    const task = await newTask(team.project, "Papierkorb");
    await share("member", task.id, own.member);
    await ok(
      call("colleague", "DELETE", `/tasks/${task.id}`, undefined, {
        "If-Match": String(versionOf(task.id)),
      }),
    );
    const from = position();
    const restored = await ok(
      call("colleague", "POST", `/tasks/${task.id}/restore`, {
        version: versionOf(task.id),
        projectId: own.colleague,
      }),
    );
    expect(restored).toMatchObject({
      projects: [{ id: own.colleague }],
      hiddenProjects: 0,
    });
    expect(JSON.stringify(restored)).not.toContain(own.member);
    expect(projectsOf(task.id)).toEqual([own.colleague]);
    expect(withoutProject()).toBe("0");
    expect(await status(call("member", "GET", `/tasks/${task.id}`))).toBe(404);
    expect(await told("member", from, task.id)).toEqual([
      { kind: "delete", projectId: own.member, version: null },
    ]);
  });

  it("stays with who takes it out themselves, and ends for the other", async () => {
    const task = await newTask(team.project, "Selbst");
    await share("member", task.id, own.member);
    await share("colleague", task.id, own.colleague);
    await ok(leave("member", task.id, team.project));
    expect(projectsOf(task.id)).toEqual([own.member]);
    expect(await status(call("member", "GET", `/tasks/${task.id}`))).toBe(200);
    expect(await status(call("colleague", "GET", `/tasks/${task.id}`))).toBe(
      404,
    );
  });
});

describe("whoever only reads the task in the team", () => {
  it("takes it out of their own project, and of no other", async () => {
    const task = await newTask(team.project, "Nur lesen");
    await share("member", task.id, own.member);
    const become = (key: string) =>
      admin(
        `UPDATE app.place_member SET role_id = ${role(key)} WHERE place_id = '${team.project}' AND user_id = '${ids.member}';`,
      );
    become("project_viewer");
    try {
      const version = versionOf(task.id);
      expect(
        await previewSharing(actor("member"), task.id, team.project),
      ).toEqual({ status: "forbidden" });
      expect(
        await previewSharing(actor("member"), task.id, own.member),
      ).toMatchObject({ status: "remove" });
      expect(
        await removeTaskFromProject(
          actor("member"),
          task.id,
          own.member,
          version - 1,
        ),
      ).toEqual({ status: "version_conflict", currentVersion: version });
      expect(await status(leave("member", task.id, team.project))).toBe(403);
      await ok(leave("member", task.id, own.member));
      expect(projectsOf(task.id)).toEqual([team.project]);
      expect(versionOf(task.id)).toBe(version);
      expect(
        sql(
          `SELECT count(*) FROM app.task_history WHERE task_id = '${task.id}' AND field = 'projects' AND new_value IS NULL AND project_id = '${own.member}'`,
        ),
      ).toBe("1");
      expect(await status(call("member", "GET", `/tasks/${task.id}`))).toBe(
        200,
      );
    } finally {
      become("project_editor");
    }
  });
});
