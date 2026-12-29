import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeProject,
  createOwnProject,
  getProject,
  handOverProjects,
  type ProjectChange,
} from "@/lib/projects";
import { getTask, resolveShortId, type ShortIdScope } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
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
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";
import { databaseSession, waitFor } from "./stack";

// Codes of projects and numbers of tasks. The operations run against the runtime role through
// psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Task = Doc & { shortId: string };

/** A project of the team that the member manages and the colleague edits, or with other people. */
function newProject(
  name: string,
  people: Partial<Record<Name, string>> = {
    member: "project_manager",
    colleague: "project_editor",
  },
  workspace = ws.own,
): string {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${workspace}', '${name}');
${Object.entries(people)
  .map(
    ([n, key]) =>
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${workspace}', 'project', '${ids[n as Name]}', ${role(key)});`,
  )
  .join("\n")}`);
  return id;
}
async function newOwnProject(n: Name, name: string): Promise<string> {
  const created = await createOwnProject(actor(n), ws.own, name);
  if (created.status !== "created") throw new Error(created.status);
  return created.project.id;
}
const codeOf = (project: string) =>
  sql(`SELECT code FROM app.project WHERE id = '${project}'`);
const newTask = (project: string, title = "Aufgabe", n: Name = "member") =>
  ok<Task>(call(n, "POST", `/projects/${project}/tasks`, { title }), 201);
const share = (task: Doc, project: string) =>
  ok<Task>(
    call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
      version: task.version,
    }),
  );
async function leave(task: Doc, project: string): Promise<Task> {
  await ok(
    call(
      "member",
      "DELETE",
      `/tasks/${task.id}/projects/${project}`,
      undefined,
      { "If-Match": String(task.version) },
    ),
  );
  return ok<Task>(call("member", "GET", `/tasks/${task.id}`));
}
const shortIdFor = async (n: Name, task: Doc, tokenId?: string) =>
  (await getTask({ ...actor(n), tokenId }, task.id, ["shortId"]))?.shortId;
/** The task that a short id leads to, or how many there are. */
async function find(
  n: Name,
  shortId: string,
  scope: ShortIdScope = { workspaceId: ws.own },
  tokenId?: string,
) {
  const found = await resolveShortId({ ...actor(n), tokenId }, shortId, scope);
  if (found.status === "found") return found.task.taskId;
  return found.status === "ambiguous" ? found.tasks.length : null;
}
const change = async (
  project: string,
  what: Omit<ProjectChange, "version">,
  n: Name = "member",
) =>
  changeProject(actor(n), project, {
    ...what,
    version: Number(
      sql(`SELECT version FROM app.project WHERE id = '${project}'`),
    ),
  });
const numberOf = (shortId: string) => Number(shortId.split("-")[1]);

beforeAll(setUp);
afterAll(tearDown);

describe("the code of a new project", () => {
  it("comes from its name, whatever that is made of", () => {
    const made = [
      ["Website", "WEB"],
      ["website", "WEB2"],
      ["Relaunch Shop", "RS"],
      ["Kunde / Müller - Neue Seite", "KMNS"],
      ["Übergabe", "UEB"],
      ["Façade", "FAC"],
      ["Сайт", "PRJ"],
      ["2024", "PRJ2"],
      ["X", "X1"],
    ].map(([name, code]) => ({ id: randomUUID(), name, code }));
    admin(
      `INSERT INTO app.project (id, workspace_id, name) VALUES ${made.map(({ id, name }) => `('${id}', '${ws.other}', '${name}')`).join(",")};`,
    );
    expect(made.map(({ id }) => codeOf(id))).toEqual(
      made.map(({ code }) => code),
    );
  });

  it("is another one for each of many with the same name", () => {
    const codes = admin(`INSERT INTO app.project (workspace_id, name)
  SELECT '${ws.other}', 'Garten' FROM generate_series(1, 120);
SELECT code FROM app.project WHERE workspace_id = '${ws.other}' AND name = 'Garten';`).split(
      "\n",
    );
    expect(new Set(codes).size).toBe(120);
    expect(codes).toEqual(expect.arrayContaining(["GAR", "GAR2", "GAR120"]));
  });

  it("is another one for two that are created at the same moment", async () => {
    const [first, second] = [databaseSession(), databaseSession()];
    const insert = `INSERT INTO app.project (workspace_id, name) VALUES ('${ws.other}', 'Zugleich') RETURNING code;`;
    try {
      expect(await first.run(`BEGIN;\n${insert}`)).toBe("ZUG");
      const waiting = second.run(insert);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await first.run("COMMIT;");
      expect(await waiting).toBe("ZUG2");
    } finally {
      await first.end();
      await second.end();
    }
  });

  it("is only unique among the projects of a personal area", async () => {
    const shared = newProject("Fahrrad");
    const own = await newOwnProject("member", "Fahrrad");
    const again = await newOwnProject("member", "Fahrrad");
    const other = await newOwnProject("friend", "Fahrrad");
    expect([shared, own, again, other].map(codeOf)).toEqual([
      "FAH",
      "FAH",
      "FAH2",
      "FAH",
    ]);
    expect(await getProject(actor("member"), own)).toMatchObject({
      code: "FAH",
      hidesShortIds: false,
      version: 1,
    });
  });
});

describe("the number of a task", () => {
  it("counts up in its project, subtasks included", async () => {
    const project = newProject("Dachboden");
    const first = await newTask(project);
    const below = await ok<Task>(
      call("member", "POST", `/tasks/${first.id}/subtasks`, {
        title: "Darunter",
      }),
      201,
    );
    expect([first.shortId, below.shortId]).toEqual(["DAC-1", "DAC-2"]);
    expect(below.parent).toMatchObject({ id: first.id, shortId: "DAC-1" });
  });

  it("waits for nobody, and none is given twice", async () => {
    const project = newProject("Keller");
    const session = databaseSession();
    const held = randomUUID();
    await session.run(`BEGIN;
INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${held}', '${project}', '${ws.own}');
INSERT INTO app.task (id, workspace_id, title, status_id)
  SELECT '${held}', '${ws.own}', 'Lange', id FROM app.task_status WHERE workspace_id = '${ws.own}' LIMIT 1;`);
    let made: Task[];
    try {
      // The other transaction is still open. One token may have ten requests at the same time.
      made = await Promise.all(
        Array.from({ length: 8 }, (_, i) => newTask(project, `Zugleich ${i}`)),
      );
      await session.run("COMMIT;");
    } finally {
      await session.end();
    }
    const numbers = [
      ...made.map(({ shortId }) => shortId),
      (await shortIdFor("member", { id: held, version: 1 }))!,
    ].map(numberOf);
    expect(numbers.sort((a, b) => a - b)).toEqual(
      Array.from({ length: 9 }, (_, i) => i + 1),
    );
  });

  it("is not given again after a task is gone for good", async () => {
    const project = newProject("Schuppen");
    const gone = await newTask(project);
    admin(`DELETE FROM app.task WHERE id = '${gone.id}';`);
    expect(
      sql(`SELECT count(*) FROM app.task_number WHERE task_id = '${gone.id}'`),
    ).toBe("0");
    expect((await newTask(project)).shortId).toBe("SCH-2");
    expect(await find("member", "SCH-1")).toBeNull();
  });

  it("comes with an import too, and not from the source", async () => {
    const project = newProject("Umzug");
    await newTask(project, "Vorher");
    const send = (path: string, version: number) =>
      ok(
        call("member", "POST", `/imports/${path}`, undefined, {
          "If-Match": `"${version}"`,
        }),
      );
    const settled = (id: string, status: string) =>
      waitFor(
        async () =>
          sql(`SELECT status FROM app.task_import WHERE id = '${id}'`),
        (now) => now !== status,
        90_000,
        200,
      );
    const started = await ok(
      call("member", "POST", `/projects/${project}/imports`, {
        formatVersion: 1,
        source: "kurz-id",
        tasks: Array.from({ length: 30 }, (_, i) => ({
          id: `UMZ-${i + 500}`,
          title: `Kiste ${i}`,
        })),
      }),
      201,
    );
    await send(`${started.id}/preview`, started.version);
    expect(await settled(started.id, "previewing")).toBe("previewed");
    const { version } = await ok(
      call("member", "GET", `/imports/${started.id}`),
    );
    await send(`${started.id}/execution`, version);
    expect(await settled(started.id, "executing")).toBe("executed");
    const numbers = sql(
      `SELECT string_agg(number::text, ',' ORDER BY number) FROM app.task_number WHERE project_id = '${project}' AND is_origin`,
    );
    expect(numbers).toBe(Array.from({ length: 31 }, (_, i) => i + 1).join(","));
  });

  it("was given to existing tasks in the order of their creation", async () => {
    const [first, second] = [newProject("Altbau"), newProject("Neubau")];
    const tasks: Task[] = [];
    for (const title of ["a", "b", "c"]) {
      tasks.push(await newTask(first, title));
    }
    await share(tasks[0]!, second);
    const [a, b, c] = tasks.map(({ id }) => id);
    // As if the migration had not run for these yet, with the last one created first.
    admin(`UPDATE app.task SET created_at = created_at - interval '1 day' WHERE id = '${c}';
DELETE FROM app.task_number WHERE project_id IN ('${first}', '${second}');
${readFileSync("db/migrations/V202612290557__task_short_ids_existing.sql", "utf8")}`);
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', task_id, number, is_origin), ',' ORDER BY project_id = '${second}', number)
           FROM app.task_number WHERE project_id IN ('${first}', '${second}')`,
      ).split(","),
    ).toEqual([`${c} 1 t`, `${a} 2 t`, `${b} 3 t`, `${a} 1 f`]);
  });
});

describe("a task in several projects", () => {
  it("keeps the short id of where it was created, and every other one leads to it", async () => {
    const [origin, next] = [newProject("Quelle"), newProject("Ziel")];
    await newTask(next);
    let task = await newTask(origin);
    expect(task.shortId).toBe("QUE-1");
    task = await share(task, next);
    expect(task.shortId).toBe("QUE-1");
    task = await leave(task, origin);
    expect(task.shortId).toBe("QUE-1");
    for (const shortId of ["QUE-1", "que-1", "ZIE-2"]) {
      expect(await find("member", shortId), shortId).toBe(task.id);
    }

    // Back again it has its former number, and so it does in the other one.
    await newTask(origin);
    task = await share(task, origin);
    task = await leave(task, next);
    task = await share(task, next);
    expect(
      sql(
        `SELECT string_agg(number::text, ',' ORDER BY number) FROM app.task_number WHERE task_id = '${task.id}'`,
      ),
    ).toBe("1,2");
  });

  it("shows whoever does not see the origin the number of a project they see", async () => {
    const hidden = newProject("Geheimer Kunde", { member: "project_manager" });
    const [open, further] = [newProject("Offen"), newProject("Weiter")];
    let task = await newTask(hidden);
    task = await share(task, open);
    task = await share(task, further);
    expect(await shortIdFor("member", task)).toBe("GK-1");
    expect(await shortIdFor("colleague", task)).toBe("OFF-1");

    // Like a short id that was never given.
    const scopes = [{ workspaceId: ws.own }, {}, { projectId: hidden }];
    for (const scope of scopes) {
      expect(await find("colleague", "GK-1", scope)).toBeNull();
      expect(await find("colleague", "GK-99", scope)).toBeNull();
    }
    expect(await find("colleague", "1", { projectId: hidden })).toBeNull();
    expect(await find("colleague", "OFF-1")).toBe(task.id);

    // So it is for a token of somebody who sees both.
    const tokenId = randomUUID();
    const { hash } = createApiTokenValue();
    admin(`INSERT INTO app.api_token (id, user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${tokenId}', '${ids.member}', 'eng', '${hash}', 'p', '{}', '{${open}}');`);
    expect(await shortIdFor("member", task, tokenId)).toBe("OFF-1");
    expect(await find("member", "GK-1", {}, tokenId)).toBeNull();
    expect(await find("member", "OFF-1", {}, tokenId)).toBe(task.id);

    // Row level security says the same, whatever a query asks for.
    const seen = acting(
      "colleague",
      `SELECT string_agg(p.name, ',' ORDER BY p.name) FROM task_number n LEFT JOIN project p ON p.id = n.project_id WHERE n.task_id = '${task.id}';
SELECT count(*) FROM project_code WHERE project_id = '${hidden}';`,
    );
    expect(seen).toBe("Offen,Weiter\n0");
  });

  it("does not lead to a task that is out of reach or in the trash", async () => {
    const [origin, hidden] = [
      newProject("Sichtbar"),
      newProject("Anderswo", { member: "project_manager" }),
    ];
    let task = await newTask(origin);
    task = await share(task, hidden);
    task = await leave(task, origin);
    expect(await find("colleague", "SIC-1")).toBeNull();
    expect(await find("member", "SIC-1")).toBe(task.id);
    await ok(
      call("member", "DELETE", `/tasks/${task.id}`, undefined, {
        "If-Match": String(task.version),
      }),
    );
    expect(await find("member", "SIC-1")).toBeNull();
  });
});

describe("another code", () => {
  it("renames all short ids, and the former ones go on leading to the tasks", async () => {
    const project = newProject("Webshop");
    const task = await newTask(project);
    expect(await change(project, { code: " shop1 " })).toMatchObject({
      status: "changed",
      project: { code: "SHOP1", version: 2 },
    });
    expect(await shortIdFor("member", task)).toBe("SHOP1-1");
    expect(await find("member", "WEB-1")).toBe(task.id);
    expect(await find("member", "SHOP1-1")).toBe(task.id);

    // It stays reserved for this project alone.
    const other = newProject("Webradio");
    expect(codeOf(other)).toBe("WEB2");
    expect(await change(other, { code: "WEB" })).toEqual({
      status: "code_unavailable",
    });
    expect(await change(project, { code: "WEB" })).toMatchObject({
      status: "changed",
    });
  });

  it("does not tell that a hidden project has it", async () => {
    newProject("Vertraulich", { member: "project_manager" });
    const project = newProject("Bekannt", { colleague: "project_manager" });
    expect(await change(project, { code: "VER" }, "colleague")).toEqual({
      status: "code_unavailable",
    });
    expect(codeOf(project)).toBe("BEK");
  });

  it("takes the right to manage the project and two to six letters or digits", async () => {
    const project = newProject("Rechte");
    expect(await change(project, { code: "RE" }, "colleague")).toEqual({
      status: "forbidden",
    });
    expect(await change(project, { hidesShortIds: true }, "colleague")).toEqual(
      { status: "forbidden" },
    );
    expect(await change(project, { code: "RE" }, "guest")).toEqual({
      status: "not_found",
    });
    for (const code of ["", "R", "RECHTE1", "RÄ", "R-1"]) {
      expect(await change(project, { code })).toEqual({
        status: "invalid_code",
      });
    }
    expect(
      acting(
        "colleague",
        `SELECT app.reserve_project_code('${project}', 'RE');`,
      ),
    ).toBe("f");
    // The database takes no code that is not reserved for the project.
    expect(
      acting(
        "member",
        `UPDATE project SET code = 'FREI' WHERE id = '${project}';\nSET CONSTRAINTS ALL IMMEDIATE;`,
      ),
    ).toContain("project_code_fkey");
  });

  it("and whether short ids are shown are in the audit log and the sequence of changes", async () => {
    const project = newProject("Protokoll");
    const since = sql(`SELECT now()`);
    await change(project, { hidesShortIds: true });
    await change(project, { code: "LOG" });
    expect((await getProject(actor("colleague"), project))!).toMatchObject({
      code: "LOG",
      hidesShortIds: true,
      version: 3,
    });
    expect(
      sql(
        `SELECT string_agg(concat_ws(' ', i.before, i.after), ',' ORDER BY i.id)
           FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.action = 'settings' AND i.object_id = '${project}'`,
      ),
    ).toBe(
      '{"hidesShortIds": false} {"hidesShortIds": true},{"code": "PRO2"} {"code": "LOG"}',
    );
    expect(
      sql(
        `SELECT string_agg(version::text, ',' ORDER BY version) FROM app.change
          WHERE object_id = '${project}' AND object_type = 'project' AND kind = 'upsert' AND created_at >= '${since}'`,
      ),
    ).toBe("2,3");
  });
});

describe("a short id that fits several tasks", () => {
  it("names all of them that the actor sees", async () => {
    const shared = newProject("Balkon");
    const own = await newOwnProject("member", "Balkon");
    const inTeam = await newTask(shared, "Im Team");
    const inArea = await newTask(own, "Eigene");
    expect([inTeam.shortId, inArea.shortId]).toEqual(["BAL-1", "BAL-1"]);
    const found = await resolveShortId(actor("member"), "BAL-1");
    if (found.status !== "ambiguous") throw new Error(found.status);
    expect(found.tasks).toHaveLength(2);
    expect(found.tasks).toEqual(
      expect.arrayContaining([
        {
          taskId: inTeam.id,
          title: "Im Team",
          shortId: "BAL-1",
          project: { id: shared, name: "Balkon" },
          workspace: { id: ws.own, name: expect.any(String) },
        },
        expect.objectContaining({ taskId: inArea.id }),
      ]),
    );
    expect(await find("colleague", "BAL-1")).toBe(inTeam.id);
    expect(await find("member", "1", { projectId: own })).toBe(inArea.id);
  });

  it("asks only in the workspaces the actor is in", async () => {
    const here = newProject("Terrasse");
    const there = newProject(
      "Terrasse",
      { outsider: "project_manager" },
      ws.other,
    );
    const mine = await newTask(here);
    const foreign = await newTask(there, "Fremd", "outsider");
    expect(foreign.shortId).toBe(mine.shortId);
    expect(await find("member", "TER-1", {})).toBe(mine.id);
    expect(await find("outsider", "TER-1", {})).toBe(foreign.id);
    expect(await find("member", "TER-1", { workspaceId: ws.other })).toBeNull();

    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.member}', ${role("member")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${there}', '${ws.other}', 'project', '${ids.member}', ${role("project_viewer")});`);
    expect(await find("member", "TER-1", {})).toBe(2);
    expect(await find("member", "TER-1")).toBe(mine.id);
    expect(await find("member", "TER-1", { workspaceId: ws.other })).toBe(
      foreign.id,
    );
  });

  it("is found with the indexes", () => {
    const plan = admin(`SET enable_seqscan = off;
EXPLAIN SELECT n.task_id FROM app.project_code c JOIN app.task_number n ON n.project_id = c.project_id AND n.number = 1 WHERE c.code = 'BAL';`);
    expect(plan).toContain("project_code_unique");
    expect(plan).toContain("task_number_pkey");
  });
});

describe("a project of a personal area", () => {
  it("gets another code in the team where its own is taken", async () => {
    const taken = newProject("Hochbeet");
    const inTeam = await newTask(taken);
    const own = await newOwnProject("member", "Hochbeet");
    const task = await newTask(own);
    expect(await change(own, { code: "BEET" })).toMatchObject({
      status: "changed",
    });
    expect(await change(own, { code: "HOC" })).toMatchObject({
      status: "changed",
    });
    const version = (await getProject(actor("member"), own))!.version;
    expect(
      await handOverProjects(actor("member"), ws.own, [{ id: own, version }], {
        managerIds: [ids.owner],
      }),
    ).toMatchObject({ status: "handed_over" });

    expect(codeOf(own)).toBe("HOC2");
    expect(await shortIdFor("owner", task)).toBe("HOC2-1");
    expect(await find("owner", "BEET-1")).toBe(task.id);
    // The former one is that of another project of the team as well.
    expect(await find("owner", "HOC-1")).toBe(2);
    expect(await find("colleague", "HOC-1")).toBe(inTeam.id);
    expect(await change(own, { code: "HOC" }, "owner")).toEqual({
      status: "code_unavailable",
    });
  });
});
