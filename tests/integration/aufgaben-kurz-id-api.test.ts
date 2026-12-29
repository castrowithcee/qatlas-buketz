import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOwnProject } from "@/lib/projects";
import { search, type SearchFilter } from "@/lib/search";
import { listNamedHistory, searchTasks } from "@/lib/tasks";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  actor,
  admin,
  call,
  ids,
  ok,
  role,
  setRole,
  setUp,
  sql,
  team,
  tearDown,
  ws,
  type Doc,
  type Name,
} from "./persoenlicher-bereich-daten";

// Short ids over the API and in the search. How they are given and resolved is in aufgaben-kurz-id.test.ts.
vi.mock("@/lib/db", async () => import("./psql-db"));

type Task = Doc & { shortId: string; title: string };
type List<T = Task> = { data: T[]; nextCursor: string | null };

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
const newTask = (project: string, title: string, n: Name = "member") =>
  ok<Task>(call(n, "POST", `/projects/${project}/tasks`, { title }), 201);
const share = async (task: Doc, project: string) =>
  ok<Task>(
    call("member", "PUT", `/tasks/${task.id}/projects/${project}`, {
      version: task.version,
    }),
  );
const get = <T = Task>(
  path: string,
  n: Parameters<typeof call>[0] = "member",
) => ok<T>(call(n, "GET", path));
/** Status and body, for two answers that must not differ. */
async function answer(request: Promise<Response>) {
  const response = await request;
  return { status: response.status, body: await response.text() };
}
/** A token of the member for single projects. */
function tokenFor(...projects: string[]): { token: string } {
  const { token, hash } = createApiTokenValue();
  admin(`INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids)
  VALUES ('${ids.member}', 'eng', '${hash}', 'p', '{}', '{${projects.join(",")}}');`);
  return { token };
}

beforeAll(setUp);
afterAll(tearDown);

describe("an agent", () => {
  it("finds and changes a task by its short id alone", async () => {
    const project = newProject("Website");
    const made = await newTask(project, "Startseite");
    expect(made.shortId).toBe("WEB-1");
    expect(await get("/tasks/web-1")).toMatchObject({
      id: made.id,
      title: "Startseite",
    });
    const changed = await ok<Task>(
      call("member", "PATCH", "/tasks/WEB-1", {
        version: made.version,
        title: "Neue Startseite",
      }),
    );
    expect(changed).toMatchObject({ id: made.id, version: made.version + 1 });
    // The version still counts, whatever the task is called by.
    const outdated = await call("member", "PATCH", "/tasks/WEB-1", {
      version: made.version,
      title: "Zu spät",
    });
    expect(outdated.status).toBe(409);
    expect((await outdated.json()).error).toMatchObject({
      code: "version_conflict",
      currentVersion: changed.version,
    });
    // And so do the rights.
    const reader = newProject("Nur lesen", {
      member: "project_manager",
      colleague: "project_viewer",
    });
    await newTask(reader, "Geschützt");
    const refused = await call("colleague", "PATCH", "/tasks/NL-1", {
      version: 1,
      title: "Nein",
    });
    expect(refused.status).toBe(403);
  });

  it("names tasks by short ids in every part of a request", async () => {
    const project = newProject("Kueche");
    const [a, b, c] = [
      await newTask(project, "a"),
      await newTask(project, "b"),
      await newTask(project, "c"),
    ];
    expect([a, b, c].map(({ shortId }) => shortId)).toEqual([
      "KUE-1",
      "KUE-2",
      "KUE-3",
    ]);

    // Body, path and query.
    const below = await ok<Task & { parent: Task }>(
      call("member", "PUT", "/tasks/KUE-2/parent", {
        version: b.version,
        parent: "kue-1",
      }),
    );
    expect(below.parent).toEqual({
      id: a.id,
      shortId: "KUE-1",
      title: "a",
      statusCategory: "open",
    });
    for (const parent of ["KUE-1", "1", a.id]) {
      const { data } = await get<List>(
        `/projects/${project}/tasks?parent=${parent}`,
      );
      expect(
        data.map(({ id }) => id),
        parent,
      ).toEqual([b.id]);
    }
    const { blockedBy } = await ok<{ blockedBy: Task[] }>(
      call("member", "PUT", "/tasks/KUE-3/blocked-by/KUE-1"),
    );
    expect(blockedBy).toMatchObject([{ id: a.id, shortId: "KUE-1" }]);
    await ok(
      call("member", "POST", "/tasks/KUE-1/subtasks", { title: "d" }),
      201,
    );

    // In the path of a project the number alone is enough.
    const place = await get<Doc>(`/projects/${project}/tasks/3`);
    const moved = await ok<Doc>(
      call("member", "PATCH", `/projects/${project}/tasks/3`, {
        version: place.version,
        after: "1",
      }),
    );
    expect(moved).toMatchObject({ task: c.id, project });
    expect((await call("member", "GET", "/tasks/3")).status).toBe(404);

    // Links, from both sides.
    const linked = await ok(
      call("member", "PUT", `/pages/${team.page}/links/task/KUE-3`),
    );
    expect(linked).toMatchObject({ id: c.id, title: "c", shortId: "KUE-3" });
    const { data } = await get<List>("/tasks/KUE-3/links");
    expect(data).toMatchObject([{ id: team.page, shortId: null }]);
  });

  it("does so inside of a batch", async () => {
    const project = newProject("Stapel");
    const made = await newTask(project, "eins");
    const { results } = await ok<{ results: { status: number; body: Task }[] }>(
      call("member", "POST", "/batch", {
        operations: [
          {
            method: "PATCH",
            path: "/api/v1/tasks/STA-1",
            body: { version: made.version, title: "zwei" },
          },
          {
            method: "POST",
            path: "/api/v1/tasks/sta-1/subtasks",
            body: { title: "darunter" },
          },
          {
            method: "PATCH",
            path: "/api/v1/tasks/STA-99",
            body: { version: 1, title: "fehlt" },
          },
        ],
      }),
    );
    expect(results.map(({ status }) => status)).toEqual([200, 201, 404]);
    expect(results[0]!.body).toMatchObject({ id: made.id, title: "zwei" });
    expect(results[1]!.body).toMatchObject({ parent: { id: made.id } });
  });

  it("brings a task back from the trash", async () => {
    const project = newProject("Tonne");
    const made = await newTask(project, "Weg");
    const gone = await ok<Task>(
      call("member", "DELETE", "/tasks/TON-1", undefined, {
        "If-Match": String(made.version),
      }),
    );
    expect(gone).toMatchObject({ id: made.id, shortId: "TON-1" });
    expect((await call("member", "GET", "/tasks/TON-1")).status).toBe(404);
    const { data } = await get<List>(`/projects/${project}/trash/tasks`);
    expect(data).toMatchObject([{ id: made.id, shortId: "TON-1" }]);
    const back = await ok(
      call("member", "POST", "/tasks/TON-1/restore", { version: gone.version }),
    );
    expect(back).toMatchObject({ id: made.id, shortId: "TON-1" });
    // It is not there any more.
    const again = await call("member", "POST", "/tasks/TON-1/restore", {
      version: gone.version,
    });
    expect(again.status).toBe(404);
  });

  it("gets the stored answer for a repeated key, whatever the short id leads to by then", async () => {
    const made = await newTask(newProject("Erstes"), "Hier");
    const key = randomUUID();
    const send = () =>
      call(
        "member",
        "PATCH",
        "/tasks/ERS-1",
        { version: made.version, title: "Geändert" },
        { "Idempotency-Key": key },
      );
    const answered = await ok<Task>(send());
    admin(
      `UPDATE app.task_number SET number = 77 WHERE task_id = '${made.id}';`,
    );
    expect((await call("member", "GET", "/tasks/ERS-1")).status).toBe(404);
    expect(await ok(send())).toEqual(answered);
  });

  it("puts a task into a field of a base that links to tasks", async () => {
    setRole("member", "project_manager", team.base);
    const project = newProject("Regal");
    const made = await newTask(project, "Brett");
    const table = await ok(
      call("member", "POST", `/bases/${team.base}/tables`, { name: "Teile" }),
      201,
    );
    const path = `/bases/${team.base}/tables/${table.id}`;
    const { data: fields } = await get<List<Doc>>(`${path}/fields`);
    const field = await ok(
      call("member", "POST", `${path}/fields`, {
        name: "Aufgabe",
        type: "link",
        link: { kind: "task" },
      }),
      201,
    );
    const entry = await ok(
      call("member", "POST", `${path}/entries`, {
        // A text stays a text.
        values: { [fields[0]!.id]: "REG-1", [field.id]: ["REG-1"] },
      }),
      201,
    );
    expect(entry).toMatchObject({
      name: "REG-1",
      values: { [field.id]: [made.id] },
      links: {
        [field.id]: {
          targets: [{ id: made.id, name: "Brett", shortId: "REG-1" }],
        },
      },
    });
    const { data: found } = await get<List<Doc>>(
      `${path}/entries?filter=${encodeURIComponent(JSON.stringify({ [field.id]: "reg-1" }))}`,
    );
    expect(found).toMatchObject([{ id: entry.id }]);
  });
});

describe("a short id that leads to nothing", () => {
  it("is answered like an unknown id, whether it is hidden, unknown or misspelled", async () => {
    const hidden = newProject("Vertraulich", { member: "project_manager" });
    await newTask(hidden, "Geheim");
    const open = newProject("Offenes");
    const made = await newTask(open, "Offen");
    const wrong = ["VER-1", "VER-99", "XYZ-1", "OFF-0", "OFF1", "quatsch"];
    const requests: ((id: string) => Promise<Response>)[] = [
      (id) => call("colleague", "GET", `/tasks/${id}`),
      (id) => call("colleague", "GET", `/projects/${open}/tasks?parent=${id}`),
      (id) =>
        call("colleague", "PATCH", `/tasks/${id}`, { version: 1, title: "x" }),
      (id) =>
        call("colleague", "PUT", `/tasks/${made.id}/parent`, {
          version: made.version,
          parent: id,
        }),
      (id) => call("colleague", "PUT", `/tasks/OFF-1/blocked-by/${id}`),
      (id) => call("colleague", "PUT", `/pages/${team.page}/links/task/${id}`),
      (id) => call("colleague", "POST", `/tasks/${id}/restore`, { version: 1 }),
    ];
    for (const [index, request] of requests.entries()) {
      const unknown = await answer(request(randomUUID()));
      for (const id of wrong) {
        expect(await answer(request(id)), `${index} ${id}`).toEqual(unknown);
      }
    }
    // The number of a hidden project tells nothing either.
    const inHidden = await answer(
      call("colleague", "GET", `/projects/${hidden}/tasks/1`),
    );
    expect(inHidden).toEqual(
      await answer(call("colleague", "GET", `/projects/${hidden}/tasks/999`)),
    );
  });

  it("does not lead into another workspace than that of the path", async () => {
    const foreign = newProject(
      "Zaun",
      { outsider: "project_manager" },
      ws.other,
    );
    await newTask(foreign, "Fremd", "outsider");
    expect((await call("member", "GET", "/tasks/ZAU-1")).status).toBe(404);
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${ws.other}', '${ids.friend}', ${role("member")});
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${foreign}', '${ws.other}', 'project', '${ids.friend}', ${role("project_editor")});`);
    const here = newProject("Zaun", { friend: "project_manager" });
    const mine = await newTask(here, "Meiner", "friend");

    // Without a place both are meant.
    const both = await call("friend", "GET", "/tasks/zau-1");
    expect(both.status).toBe(400);
    const { error } = await both.json();
    expect(error).toMatchObject({
      code: "ambiguous_short_id",
      field: "taskId",
      matches: expect.arrayContaining([
        {
          id: mine.id,
          shortId: "ZAU-1",
          title: "Meiner",
          project: { id: here, name: "Zaun" },
          workspace: { id: ws.own, name: expect.any(String) },
        },
      ]),
    });
    expect(error.matches).toHaveLength(2);

    // The other task of the path, or its project, says which one.
    const second = await newTask(here, "Zweiter", "friend");
    const { blockedBy } = await ok<{ blockedBy: Task[] }>(
      call("friend", "PUT", `/tasks/${second.id}/blocked-by/ZAU-1`),
    );
    expect(blockedBy.map(({ id }) => id)).toEqual([mine.id]);
    expect(
      await get<{ task: string }>(`/projects/${here}/tasks/ZAU-1`, "friend"),
    ).toMatchObject({ task: mine.id });
  });

  it("does not keep an ambiguous answer, which holds titles", async () => {
    const shared = newProject("Pumpe");
    const made = await createOwnProject(actor("member"), ws.own, "Pumpe");
    if (made.status !== "created") throw new Error(made.status);
    const inTeam = await newTask(shared, "Im Team");
    const own = await newTask(made.project.id, "Eigene");
    const headers = { "Idempotency-Key": randomUUID() };
    const send = () =>
      call(
        "member",
        "PATCH",
        "/tasks/PUM-1",
        { version: inTeam.version, title: "Neu" },
        headers,
      );
    expect((await send()).status).toBe(400);
    expect(
      sql(
        `SELECT count(*) FROM app.idempotency_key WHERE key = '${headers["Idempotency-Key"]}'`,
      ),
    ).toBe("0");
    await ok(
      call("member", "DELETE", `/tasks/${own.id}`, undefined, {
        "If-Match": String(own.version),
      }),
    );
    expect(await ok(send())).toMatchObject({ id: inTeam.id, title: "Neu" });
  });
});

describe("a task whose origin is hidden", () => {
  it("shows the short id of a project that the reader sees, wherever it is named", async () => {
    const hidden = newProject("Geheimer Kunde", { member: "project_manager" });
    const open = newProject("Bekannt");
    const next = await newTask(open, "Nachbar");
    let task = await newTask(hidden, "Unterwegs");
    task = await share(task, open);
    await ok(call("member", "PUT", `/tasks/${next.id}/blocked-by/${task.id}`));
    await ok(call("member", "PUT", `/pages/${team.page}/links/task/GK-1`));

    const narrow = tokenFor(open);
    for (const [who, shortId] of [
      ["member", "GK-1"],
      ["colleague", "BEK-2"],
      [narrow, "BEK-2"],
    ] as const) {
      const mine = <T>(path: string) => get<T>(path, who);
      const { data } = await mine<List>(
        `/projects/${open}/tasks?fields=id,shortId`,
      );
      expect(data).toContainEqual({ id: task.id, shortId });
      const { blockedBy } = await mine<{ blockedBy: Task[] }>(
        `/tasks/${next.id}`,
      );
      expect(blockedBy).toMatchObject([{ shortId }]);
      const hits = await mine<List>(`/search?q=Unterwegs&project=${open}`);
      expect(hits.data).toMatchObject([{ id: task.id, shortId }]);
      const csv = await call(
        who,
        "GET",
        `/projects/${open}/export/tasks?delimiter=%3B`,
      ).then((response) => response.text());
      expect(csv.split("\r\n")[0]).toMatch(/;"Kurz-ID"$/);
      expect(csv).toContain(`;"${shortId}"\r\n`);
      if (shortId === "GK-1") continue;
      expect(csv).not.toContain("GK-");
      expect((await call(who, "GET", "/tasks/GK-1")).status).toBe(404);
      expect((await mine<List>("/search?q=GK-1")).data).toEqual([]);
      expect((await mine<Task>("/tasks/bek-2")).id).toBe(task.id);
    }

    const history = await listNamedHistory(actor("colleague"), next.id, {
      descending: true,
      limit: 10,
      after: null,
    });
    if (history.status !== "ok") throw new Error(history.status);
    expect(history.shortIds).toEqual({ [task.id]: "BEK-2" });
    expect(JSON.stringify(history)).not.toContain("GK-");

    const document = await get<{
      projects: { id: string; code: string }[];
      tasks: Task[];
    }>(`/workspaces/${ws.own}/export`, "colleague");
    expect(document.tasks.find(({ id }) => id === task.id)!.shortId).toBe(
      "BEK-2",
    );
    expect(document.projects.find(({ id }) => id === open)!.code).toBe("BEK");
    expect(JSON.stringify(document)).not.toContain("GK-");
  });

  it("tells nothing of an own project in the export of the team", async () => {
    const made = await createOwnProject(actor("member"), ws.own, "Privates");
    if (made.status !== "created") throw new Error(made.status);
    const open = newProject("Gemeinsam");
    const task = await newTask(made.project.id, "Von mir");
    await share(task, open);
    expect((await get(`/tasks/${task.id}`)).shortId).toBe("PRI-1");
    const { tasks } = await get<{ tasks: Task[] }>(
      `/workspaces/${ws.own}/export`,
    );
    expect(tasks.find(({ id }) => id === task.id)!.shortId).toBe("GEM-1");
  });
});

describe("the search", () => {
  const find = (
    text: string,
    filter: SearchFilter = {},
    more: Partial<Parameters<typeof search>[1]> = {},
  ) =>
    search(actor("member"), {
      text,
      filter,
      limit: 25,
      after: null,
      counts: true,
      ...more,
    });
  const titles = async (...input: Parameters<typeof find>) =>
    (await find(...input)).items.map(({ title }) => title);

  it("puts the task of a short id first, and still finds texts with it", async () => {
    const project = newProject("Suchen");
    const other = newProject("Andere Suche");
    const wanted = await newTask(project, "Gesucht");
    await newTask(other, "Folgt auf SUC-1");
    for (const text of ["SUC-1", "suc-1", " SUC-1 "]) {
      const page = await find(text);
      expect(page.items.map(({ title }) => title)).toEqual([
        "Gesucht",
        "Folgt auf SUC-1",
      ]);
      expect(page.items[0]).toMatchObject({
        id: wanted.id,
        shortId: "SUC-1",
        place: { id: project },
      });
      expect(page.counts!.task).toEqual({ count: 2, more: false });
    }
    // The number alone needs a project.
    expect(await titles("1")).not.toContain("Gesucht");
    expect((await titles("1", {}, { projectId: project }))[0]).toBe("Gesucht");
    expect((await titles("1", { place: [project] }))[0]).toBe("Gesucht");
    const overApi = await get<List>(`/search?q=1&project=${project}&limit=1`);
    expect(overApi.data).toMatchObject([{ id: wanted.id, shortId: "SUC-1" }]);

    // A former code still counts.
    const { version } = await get<Doc>(`/projects/${project}`);
    await ok(
      call("member", "PATCH", `/projects/${project}`, {
        version,
        code: "find",
      }),
    );
    expect((await find("SUC-1")).items[0]).toMatchObject({
      id: wanted.id,
      shortId: "FIND-1",
    });
  });

  it("keeps filters, pages and numbers consistent", async () => {
    const [first, second] = [newProject("Blatt"), newProject("Blaetter")];
    const wanted = await newTask(first, "BLA-1 steht auch im Titel");
    for (const n of [1, 2, 3]) await newTask(second, `Nach BLA-1, Teil ${n}`);
    const whole = await find("BLA-1");
    expect(whole.items).toHaveLength(4);
    expect(whole.items[0]!.id).toBe(wanted.id);
    expect(whole.counts!.task.count).toBe(4);

    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let after = null;
      do {
        const page = await find("BLA-1", {}, { limit, after, counts: false });
        seen.push(...page.items.map(({ id }) => id));
        after = page.next;
      } while (after);
      expect(seen, String(limit)).toEqual(whole.items.map(({ id }) => id));
    }

    expect(await titles("BLA-1", { place: [second] })).not.toContain(
      wanted.title,
    );
    expect(await titles("BLA-1", { kind: ["page"] })).toEqual([]);
    expect(await titles("BLA-1", { workspace: [ws.other] })).toEqual([]);
    expect(await titles("BLA-1", { archived: true })).toEqual([]);
    expect(await titles("BLA-1", { status: [randomUUID()] })).toEqual([]);
  });

  it("finds it in the trash only where the trash is asked for", async () => {
    const project = newProject("Moder");
    const made = await newTask(project, "Liegt unten");
    await ok(
      call("member", "DELETE", "/tasks/MOD-1", undefined, {
        "If-Match": String(made.version),
      }),
    );
    expect(await titles("MOD-1")).toEqual([]);
    const { items } = await find("mod-1", { deleted: true });
    expect(items).toMatchObject([
      { id: made.id, shortId: "MOD-1", deletion: { below: 0 } },
    ]);
  });

  it("offers a task by its short id as another end", async () => {
    const project = newProject("Auswahl");
    const [a, b] = [
      await newTask(project, "Zuletzt"),
      await newTask(project, "Aufgabe 1"),
    ];
    for (const text of ["AUS-1", "1"]) {
      const { items } = (await searchTasks(actor("member"), project, text))!;
      expect(items[0], text).toMatchObject({ id: a.id, shortId: "AUS-1" });
    }
    expect(
      (await searchTasks(actor("member"), project, "1", a.id))!.items.map(
        ({ id }) => id,
      ),
    ).toEqual([b.id]);
  });
});

describe("the code of a project over the API", () => {
  it("is read and changed like its name", async () => {
    const project = newProject("Kasten");
    const read = await get<Doc>(`/projects/${project}`);
    expect(read).toMatchObject({ code: "KAS", hidesShortIds: false });
    const changed = await ok(
      call("member", "PATCH", `/projects/${project}`, {
        version: read.version,
        code: "box",
        hidesShortIds: true,
      }),
    );
    expect(changed).toMatchObject({ code: "BOX", hidesShortIds: true });
    const refuse = async (n: Name, code: string) => {
      const response = await call(n, "PATCH", `/projects/${project}`, {
        version: changed.version,
        code,
      });
      return [response.status, (await response.json()).error.field];
    };
    expect(await refuse("member", "zu lang")).toEqual([400, "code"]);
    newProject("Belegt");
    expect(await refuse("member", "BEL")).toEqual([409, "code"]);
    expect((await refuse("colleague", "FREI"))[0]).toBe(403);
    // Short ids go on being told where the pages leave them out.
    expect((await newTask(project, "Drin")).shortId).toBe("BOX-1");
  });
});
