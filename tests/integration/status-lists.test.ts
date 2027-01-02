import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acting,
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
import { psql, psqlSession } from "./stack";

// The lists of statuses and types: whose they are, which of them a project uses and which apply to a task. They are
// made with SQL, as no operation does it yet.

beforeAll(setUp);
afterAll(tearDown);

type Lists = { status: string; type: string };

/** A project of the team that the member manages and the colleague edits, or with other people. */
function newProject(
  name: string,
  people: Partial<Record<Name, string>> = {
    member: "project_manager",
    colleague: "project_editor",
  },
): string {
  const id = randomUUID();
  admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${id}', '${ws.own}', '${name}');
${Object.entries(people)
  .map(
    ([n, key]) =>
      `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${ws.own}', 'project', '${ids[n as Name]}', ${role(key)});`,
  )
  .join("\n")}`);
  return id;
}
/** A list of each with entries, of the workspace or of a project alone. */
function newLists(project: string | null = null, workspace = ws.own): Lists {
  const its = { status: randomUUID(), type: randomUUID() };
  const owner = `'${workspace}', ${project ? `'${project}'` : "NULL"}, 'Liste'`;
  const status = `'${workspace}', '${its.status}'`;
  const type = `'${workspace}', '${its.type}'`;
  admin(`INSERT INTO app.status_list (id, workspace_id, project_id, name) VALUES ('${its.status}', ${owner});
INSERT INTO app.type_list (id, workspace_id, project_id, name) VALUES ('${its.type}', ${owner});
INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done) VALUES
  (${status}, 'Idee', 101, 'open', false), (${status}, 'Live', 102, 'done', true),
  (${status}, 'Erledigt', 103, 'done', false), (${status}, 'Verworfen', 104, 'discarded', false);
INSERT INTO app.task_type (workspace_id, list_id, name, position) VALUES
  (${type}, 'Kampagne', 101), (${type}, 'Fehler', 102);`);
  return its;
}
const assign = (project: string, { status, type }: Lists) =>
  admin(
    `UPDATE app.project SET status_list_id = '${status}', type_list_id = '${type}' WHERE id = '${project}';`,
  );
function withOwnLists(project: string): Lists {
  const its = newLists(project);
  assign(project, its);
  return its;
}
const first = (): Lists => ({
  status: sql(`SELECT app.first_status_list('${ws.own}')`),
  type: sql(`SELECT app.first_type_list('${ws.own}')`),
});
const usedBy = (project: string) =>
  sql(
    `SELECT status_list_id || ' ' || type_list_id FROM app.project WHERE id = '${project}'`,
  );
const both = ({ status, type }: Lists) => `${status} ${type}`;

const newTask = (project: string) =>
  ok(
    call("member", "POST", `/projects/${project}/tasks`, { title: "Aufgabe" }),
    201,
  );
const versionOf = (table: string, id: string) =>
  sql(`SELECT version FROM app.${table} WHERE id = '${id}'`);
const share = (task: Doc, project: string) =>
  ok(
    call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
      version: Number(versionOf("task", task.id)),
    }),
  );
const leave = (task: Doc, project: string) =>
  ok(
    call(
      "member",
      "DELETE",
      `/tasks/${task.id}/projects/${project}`,
      undefined,
      { "If-Match": versionOf("task", task.id) },
    ),
  );
const entry = (kind: "status" | "type", list: string, name: string) =>
  sql(
    `SELECT id FROM app.task_${kind} WHERE list_id = '${list}' AND name = '${name}'`,
  );
const give = (task: Doc, { status, type }: Lists, ...names: string[]) =>
  sql(
    `UPDATE app.task SET status_id = '${entry("status", status, names[0]!)}', type_id = '${entry("type", type, names[1]!)}'
      WHERE id = '${task.id}'`,
  );
/** What the account gets for the tasks, in their order. */
const listsOf = (n: Name, ...tasks: { id: string }[]) =>
  acting(
    n,
    `SELECT l.status_list_id || ' ' || l.type_list_id FROM app.task_lists('{${tasks.map(({ id }) => id).join(",")}}') l
      ORDER BY array_position('{${tasks.map(({ id }) => id).join(",")}}'::uuid[], l.task_id);`,
  );
const statusesSeen = (n: Name, list: string) =>
  acting(n, `SELECT count(*) FROM task_status WHERE list_id = '${list}';`);

/** Into the trash, and then for good as the worker does it. */
async function purge(project: string) {
  await ok(
    call("member", "DELETE", `/projects/${project}`, undefined, {
      "If-Match": versionOf("project", project),
    }),
  );
  sql(
    `UPDATE app.trashed_place SET deleted_at = now() - interval '31 days' WHERE place_id = '${project}'`,
  );
  while (
    psql("buketz_app", `SELECT app.purge_place('${project}', 100)`) === "t"
  );
  expect(sql(`SELECT count(*) FROM app.place WHERE id = '${project}'`)).toBe(
    "0",
  );
}

describe("the lists of a workspace", () => {
  it("come with it, and its projects use them", async () => {
    expect(
      sql(
        `SELECT (SELECT string_agg(s.name, ',' ORDER BY s.position) FROM app.task_status s WHERE s.list_id = '${first().status}')
           || ' ' || (SELECT string_agg(y.name, ',' ORDER BY y.position) FROM app.task_type y WHERE y.list_id = '${first().type}')`,
      ),
    ).toBe("Offen,In Arbeit,In Prüfung,Erledigt,Verworfen Aufgabe,Fehler");
    const own = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Privat",
        personal: true,
      }),
      201,
    );
    expect([newProject("Neu"), own.id].map(usedBy)).toEqual([
      both(first()),
      both(first()),
    ]);
  });

  it("take in what the former version of the app writes", () => {
    const further = newLists();
    expect(first()).not.toEqual(further);
    const out = psql(
      "postgres",
      `BEGIN;
INSERT INTO app.task_status (workspace_id, name, position, category) VALUES ('${ws.own}', 'Alt', 99, 'open')
  RETURNING list_id, color;
INSERT INTO app.task_type (workspace_id, name, position) VALUES ('${ws.own}', 'Alt', 99) RETURNING list_id;
INSERT INTO app.project (workspace_id, name) VALUES ('${ws.own}', 'Alt') RETURNING status_list_id, type_list_id;
ROLLBACK;`,
    );
    const { status, type } = first();
    expect(out.split("\n")).toEqual([
      `${status}|orange`,
      type,
      `${status}|${type}`,
    ]);
  });

  it("give a new status its color by the place in its own list", () => {
    const { status } = newLists();
    expect(
      psql(
        "postgres",
        `BEGIN;
INSERT INTO app.task_status (workspace_id, list_id, name, position, category) VALUES ('${ws.own}', '${status}', 'Zweiter', 105, 'open')
  RETURNING color;
ROLLBACK;`,
      ),
    ).toBe("blue");
  });
});

describe("the database", () => {
  const refused = (statement: string) => psqlSession("postgres", statement);

  it("keeps a project off the lists of another project and of another workspace", () => {
    const [one, two] = [newProject("Eins"), newProject("Zwei")];
    const own = withOwnLists(one);
    const foreign = newLists(null, ws.other);
    for (const { status, type } of [own, foreign]) {
      expect(
        refused(
          `UPDATE app.project SET status_list_id = '${status}' WHERE id = '${two}';`,
        ),
      ).toContain("project_status_list_check");
      expect(
        refused(
          `UPDATE app.project SET type_list_id = '${type}' WHERE id = '${two}';`,
        ),
      ).toContain("project_type_list_check");
    }
    expect(usedBy(two)).toBe(both(first()));
    for (const statement of [
      `INSERT INTO app.status_list (workspace_id, project_id, name) VALUES ('${ws.other}', '${one}', 'X');`,
      `INSERT INTO app.task_status (workspace_id, list_id, name, position, category) VALUES ('${ws.other}', '${own.status}', 'X', 1, 'open');`,
      `INSERT INTO app.task_type (workspace_id, list_id, name, position) VALUES ('${ws.other}', '${own.type}', 'X', 1);`,
      // Still used.
      `DELETE FROM app.status_list WHERE id = '${own.status}';`,
    ]) {
      expect(refused(statement), statement).toContain("foreign key");
    }
  });

  it("has one status for the checkbox in every list", () => {
    const { status } = newLists();
    expect(
      refused(
        `INSERT INTO app.task_status (workspace_id, list_id, name, position, category, is_default_done)
           VALUES ('${ws.own}', '${status}', 'X', 9, 'done', true);`,
      ),
    ).toContain("task_status_default_done_idx");
  });

  it("lets a list become the own one of the only project that uses it", () => {
    const [one, two] = [newProject("Übernimmt"), newProject("Nutzt mit")];
    const its = newLists();
    assign(one, its);
    assign(two, its);
    const take = `UPDATE app.status_list SET project_id = '${one}' WHERE id = '${its.status}';`;
    expect(refused(take)).toContain("project_status_list_check");
    assign(two, first());
    admin(take);
    expect(usedBy(one)).toBe(both(its));
    expect(
      sql(`SELECT status_list_owner_id FROM app.project WHERE id = '${one}'`),
    ).toBe(one);
  });

  it("lets those write who manage the workspace or the project", () => {
    const project = newProject("Verwaltet");
    const own = withOwnLists(project);
    const add = (n: Name, { status, type }: Lists) =>
      acting(
        n,
        `INSERT INTO task_status (workspace_id, list_id, name, position, category) VALUES ('${ws.own}', '${status}', 'X', 200, 'open');
ROLLBACK;
BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
INSERT INTO task_type (workspace_id, list_id, name, position) VALUES ('${ws.own}', '${type}', 'X', 200);`,
      ).match(/row-level security/g)?.length ?? 0;
    expect([add("member", own), add("member", first())]).toEqual([0, 2]);
    expect([add("admin", own), add("admin", first())]).toEqual([2, 0]);
    expect([add("colleague", own), add("colleague", first())]).toEqual([2, 2]);
  });
});

describe("the lists that apply to a task", () => {
  it("are those of where it was created, then of where it is for longest", async () => {
    const [origin, next, last] = [
      newProject("Herkunft"),
      newProject("Danach"),
      newProject("Zuletzt"),
    ];
    const [a, b, c] = [newLists(), newLists(), newLists()];
    assign(origin, a);
    assign(next, b);
    assign(last, c);
    const task = await newTask(origin);
    expect(listsOf("member", task)).toBe(both(a));
    await share(task, next);
    await share(task, last);
    expect(listsOf("member", task)).toBe(both(a));
    await leave(task, origin);
    expect(listsOf("member", task)).toBe(both(b));
    // Back in the project it came from.
    await share(task, origin);
    expect(listsOf("member", task)).toBe(both(a));
    await leave(task, origin);
    await leave(task, next);
    await share(task, next);
    expect(listsOf("member", task)).toBe(both(c));
  });

  it("are found for many tasks at once, and for new ones before they are stored", async () => {
    const [one, two] = [newProject("Viele"), newProject("Andere")];
    const own = withOwnLists(one);
    const tasks = [await newTask(one), await newTask(two), await newTask(one)];
    expect(
      listsOf("member", ...tasks, { id: randomUUID() }).split("\n"),
    ).toEqual([both(own), both(first()), both(own)]);

    const fresh = [randomUUID(), randomUUID()];
    expect(
      acting(
        "member",
        `INSERT INTO task_project (task_id, project_id, workspace_id) VALUES
  ('${fresh[0]}', '${one}', '${ws.own}'), ('${fresh[1]}', '${two}', '${ws.own}');
SELECT status_list_id FROM app.task_lists('{${fresh.join(",")}}') ORDER BY task_id = '${fresh[1]}';`,
      ).split("\n"),
    ).toEqual([own.status, first().status]);
  });

  it("are told of a task in the trash only to whom the trash shows it", async () => {
    const project = newProject("Papierkorb");
    const own = withOwnLists(project);
    const task = await newTask(project);
    await ok(
      call("member", "DELETE", `/tasks/${task.id}`, undefined, {
        "If-Match": versionOf("task", task.id),
      }),
    );
    expect(listsOf("member", task)).toBe("");
    const trash = `SELECT set_config('buketz.task_trash', 'on', true) \\g /dev/null
SELECT status_list_id FROM app.task_lists('{${task.id}}');`;
    expect(acting("member", trash)).toBe(own.status);
    expect(acting("guest", trash)).toBe("");
  });

  it.each(["of the team", "in a personal area"])(
    "are known without the project they come from, one %s",
    async (where) => {
      const hidden =
        where === "of the team"
          ? newProject("Geheim", { member: "project_manager" })
          : (
              await ok(
                call("member", "POST", `/workspaces/${ws.own}/projects`, {
                  name: "Geheim",
                  personal: true,
                }),
                201,
              )
            ).id;
      const own = withOwnLists(hidden);
      const open = newProject("Offen");
      const task = await newTask(hidden);
      give(task, own, "Idee", "Kampagne");
      expect(listsOf("colleague", task)).toBe("");
      expect(statusesSeen("colleague", own.status)).toBe("0");

      await share(task, open);
      expect(listsOf("colleague", task)).toBe(both(own));
      expect(listsOf("guest", task)).toBe("");
      expect(
        await ok(call("colleague", "GET", `/tasks/${task.id}`)),
      ).toMatchObject({
        status: entry("status", own.status, "Idee"),
        type: entry("type", own.type, "Kampagne"),
      });
      // All that can be chosen, but not whose it is.
      expect(statusesSeen("colleague", own.status)).toBe("4");
      expect(
        acting(
          "colleague",
          `SELECT (SELECT count(*) FROM status_list WHERE id = '${own.status}') + (SELECT count(*) FROM type_list WHERE id = '${own.type}')
  + (SELECT count(*) FROM project WHERE id = '${hidden}');`,
        ),
      ).toBe("0");
      expect(statusesSeen("guest", own.status)).toBe("0");

      // A hidden project that the task is only in as well stays unknown with its lists.
      const aside = newProject("Nebenbei", { member: "project_manager" });
      const unused = withOwnLists(aside);
      await share(task, aside);
      expect(statusesSeen("colleague", unused.status)).toBe("0");
      expect(listsOf("colleague", task)).toBe(both(own));
    },
  );
});

describe("a project with lists of its own that is deleted for good", () => {
  it("takes them along, and its tasks elsewhere get what is there", async () => {
    const [gone, stays] = [newProject("Endet"), newProject("Bleibt")];
    const own = withOwnLists(gone);
    const cases = [
      ["Idee", "Kampagne", "Offen|-"],
      ["Erledigt", "Fehler", "Erledigt|Fehler"],
      ["Live", "Fehler", "Erledigt|Fehler"],
      ["Verworfen", "Kampagne", "Verworfen|-"],
    ] as const;
    const tasks: Doc[] = [];
    for (const [status, type] of cases) {
      const task = await newTask(gone);
      await share(task, stays);
      give(task, own, status, type);
      tasks.push(task);
    }
    const alone = await newTask(gone);
    give(alone, own, "Idee", "Kampagne");
    const before = entry("status", own.status, "Idee");

    await purge(gone);
    expect(
      sql(
        `SELECT (SELECT count(*) FROM app.status_list WHERE id = '${own.status}') + (SELECT count(*) FROM app.type_list WHERE id = '${own.type}')
              + (SELECT count(*) FROM app.task WHERE id = '${alone.id}')`,
      ),
    ).toBe("0");
    expect(listsOf("member", ...tasks).split("\n")).toEqual(
      tasks.map(() => both(first())),
    );
    expect(
      tasks.map(({ id }) =>
        sql(
          `SELECT s.name || '|' || COALESCE(y.name, '-') FROM app.task t JOIN app.task_status s ON s.id = t.status_id
             LEFT JOIN app.task_type y ON y.id = t.type_id WHERE t.id = '${id}'`,
        ),
      ),
    ).toEqual(cases.map(([, , now]) => now));
    expect(
      sql(
        `SELECT concat_ws('|', field, old_value #>> '{}', new_value #>> '{}', created_by) FROM app.task_history
          WHERE task_id = '${tasks[0]!.id}' AND field = 'status' ORDER BY seq DESC LIMIT 1`,
      ),
    ).toBe(`status|${before}|${entry("status", first().status, "Offen")}`);
  });

  it("leaves a task as it is that fits already", async () => {
    const [gone, stays] = [newProject("Endet auch"), newProject("Bleibt auch")];
    const task = await newTask(gone);
    await share(task, stays);
    const state = () =>
      sql(
        `SELECT status_id || ' ' || version FROM app.task WHERE id = '${task.id}'`,
      );
    const before = state();
    await purge(gone);
    expect(state()).toBe(before);
    expect(listsOf("member", task)).toBe(both(first()));
  });
});
