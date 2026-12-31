import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listNotifications } from "@/lib/notifications";
import { addProjectMember, removeProjectMember } from "@/lib/projects";
import { search } from "@/lib/search";
import { listChanges } from "@/lib/sync";
import { getMyTaskSetup, getTask, listTrashedTasks } from "@/lib/tasks";
import { createApiToken } from "@/lib/tokens";
import {
  acting,
  actor,
  admin,
  as,
  call,
  ids,
  ok,
  openSessions,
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
import { filesScanned, waitFor } from "./stack";

// While a project of the team has a task, only access to the team gives a right to it. A project in a
// personal area shows it and gives none: neither to its owner, who had the task there before losing the
// team, nor to an invited person, who had the task before it came into the team. The operations run
// against the runtime role through psql-db.ts, the rest over the API.
vi.mock("@/lib/db", async () => import("./psql-db"));
vi.mock("@/lib/auth/access", () => {
  const passes = (headers: Headers) => ({
    ok: true,
    session: { user: { id: headers.get("x-account") } },
  });
  return {
    checkInstanceAdmin: passes,
    checkWorkspacePermission: passes,
    getSessionFor: (headers: Headers) => ({
      user: { id: headers.get("x-account") },
      session: { id: headers.get("x-account") },
    }),
  };
});

const MARK = "Kontrafagott";
/** The owner of the private project, taken out of the team, and the one invited into it alone. */
const people = ["member", "friend"] as const;
type Person = (typeof people)[number];
type Caller = Name | { token: string };

let project = "";
/** Assigned to the member and in the team from the start, copied into the private project. */
let taken: Doc;
/** Assigned to the invited person and private from the start, came into the team. */
let given: Doc;
/** Stays in the private project alone. */
let own: Doc;
let trashed: Doc;
let file: Doc;
let attachment = "";
const comments = {} as Record<Person, string>;
const session = Object.fromEntries(
  people.map((n) => [n, randomUUID()]),
) as Record<Person, string>;
/** The position of the changes when the access ended. */
const ended = {} as Record<Person, number>;
const agents = {} as Record<Person, { all: Caller; own: Caller }>;

const gone = () => [taken, given];
const versionOf = (id: string) =>
  Number(sql(`SELECT version FROM app.task WHERE id = '${id}'`));
const position = () =>
  Number(
    sql(
      `SELECT last_seq FROM app.change_head WHERE workspace_id = '${ws.own}'`,
    ),
  );
const token = async (n: Person, projectIds: string[]) => {
  const made = await createApiToken(as(n), {
    name: "Agent",
    readOnly: false,
    allWorkspaces: projectIds.length === 0,
    workspaceIds: [],
    projectIds,
    teamspaceIds: [],
    baseIds: [],
  });
  if (made.status !== "created") throw new Error(made.status);
  return { token: made.token };
};
const share = (id: string, into: string) =>
  ok(
    call("member", "PUT", `/tasks/${id}/projects/${into}`, {
      version: versionOf(id),
    }),
  );
const teamRole = (n: Name) => ({
  userId: ids[n],
  roleId: roleId("project_editor"),
});
/** What the account is told after the position, about one of the tasks. */
async function told(n: Name, after: number) {
  const changes = await listChanges(actor(n), ws.own, { after, limit: 1000 });
  if (changes.status !== "ok") throw new Error(changes.status);
  return changes.items
    .filter(({ id }) => gone().some((task) => task.id === id))
    .map(({ id, kind, projectId, version }) => ({
      task: id === taken.id ? "taken" : "given",
      kind,
      where: projectId === project ? "own" : "team",
      version,
    }));
}
const live = (n: Person, id: string) =>
  sql(
    `SELECT concat(may_view::int, may_edit::int, may_history::int)
  FROM app.live_task_access(ARRAY['${session[n]}']::uuid[], ARRAY['${ids[n]}']::uuid[], ARRAY['${id}']::uuid[])`,
  );

beforeAll(async () => {
  setUp();
  openSessions();
  admin(
    `INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${people.map((n) => `('${session[n]}', now() + interval '1 hour', '${session[n]}', now(), '${ids[n]}')`).join(",")};`,
  );
  project = (
    await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Eigenes",
        personal: true,
      }),
      201,
    )
  ).id;
  expect(
    await addProjectMember(actor("member"), project, teamRole("friend")),
  ).toEqual({ status: "added" });
  const newTask = (where: string, title: string, assignee?: string) =>
    ok(
      call("member", "POST", `/projects/${where}/tasks`, {
        title: `${MARK} ${title}`,
        assignee,
        deadline: { date: "2030-01-01" },
      }),
      201,
    );
  taken = await newTask(team.project, "genommen", ids.member);
  given = await newTask(project, "gegeben", ids.friend);
  own = await newTask(project, "eigen", ids.friend);
  trashed = await newTask(team.project, "Papierkorb");
  await share(taken.id, project);
  await share(trashed.id, project);
  await ok(call("member", "POST", `/tasks/${taken.id}/claim`, {}), 201);
  await ok(call("friend", "POST", `/tasks/${given.id}/claim`, {}), 201);
  for (const [n, task] of [
    ["member", taken],
    ["friend", given],
  ] as const) {
    comments[n] = (
      await ok(
        call(n, "POST", `/tasks/${task.id}/comments`, { body: `Von ${n}` }),
        201,
      )
    ).id;
  }
  file = await ok(
    call("member", "POST", `/projects/${project}/files?name=Noten.txt`, "x"),
    201,
  );
  await filesScanned(ws.own);
  attachment = (
    await ok(
      call("member", "POST", `/tasks/${taken.id}/attachments`, {
        file: file.id,
      }),
      201,
    )
  ).id;
  admin(
    `INSERT INTO app.task_origin (workspace_id, project_id, source, origin_id, task_id) VALUES ('${ws.own}', '${project}', 'quelle', '1', '${taken.id}');`,
  );
  await ok(
    call("member", "DELETE", `/tasks/${trashed.id}`, undefined, {
      "If-Match": String(versionOf(trashed.id)),
    }),
  );
  for (const n of people) {
    agents[n] = { all: await token(n, []), own: await token(n, [project]) };
  }
  expect(live("member", taken.id)).toBe("111");
  expect(live("friend", given.id)).toBe("111");

  ended.friend = position();
  await share(given.id, team.project);
  ended.member = position();
  expect(
    await removeProjectMember(actor("owner"), team.project, ids.member),
  ).toEqual({ status: "removed" });
  // Life goes on in the team.
  for (const { id } of gone()) {
    await ok(
      call("colleague", "PATCH", `/tasks/${id}`, {
        version: versionOf(id),
        priority: "high",
      }),
    );
    await ok(
      call("colleague", "POST", `/tasks/${id}/comments`, {
        body: `Weiter mit [@Konto member](qatlas-one:account/${ids.member}) und [@Konto friend](qatlas-one:account/${ids.friend})`,
      }),
      201,
    );
  }
}, 240_000);

afterAll(tearDown);

describe.each(people)(
  "for %s, who only has the project in a personal area",
  (n) => {
    it("the task is not there to read", async () => {
      for (const { id } of gone()) {
        expect(await getTask(actor(n), id)).toBeNull();
        for (const path of ["", "/comments", "/attachments", "/links"]) {
          expect(
            await status(call(n, "GET", `/tasks/${id}${path}`)),
            path,
          ).toBe(404);
        }
        expect(
          await status(call(n, "GET", `/projects/${project}/tasks/${id}`)),
        ).toBe(404);
      }
      expect(await status(call(n, "GET", `/tasks/${own.id}`))).toBe(200);
    });

    it("no list and no count has it", async () => {
      const lists = [
        `/projects/${project}/tasks?limit=100`,
        `/workspaces/${ws.own}/tasks?limit=100`,
        `/workspaces/${ws.own}/tasks?assignee=${ids[n]}&limit=100`,
        `/projects/${project}/tasks?incomplete=false&limit=100`,
      ];
      for (const path of lists) {
        const { data } = await ok<{ data: Doc[] }>(call(n, "GET", path));
        const found = data.map(({ id }) => id);
        for (const { id } of gone()) expect(found, path).not.toContain(id);
      }
      const counts = await ok<{ data: { count: number }[] }>(
        call(n, "GET", `/projects/${project}/task-counts?groupBy=status`),
      );
      expect(counts.data.map(({ count }) => count)).toEqual([1]);
      const projects = await ok<{ data: Doc[] }>(
        call(n, "GET", `/workspaces/${ws.own}/projects?fields=id,progress`),
      );
      expect(projects.data.find(({ id }) => id === project)).toMatchObject({
        progress: { total: 1 },
      });
      const setup = await getMyTaskSetup(actor(n), ws.own);
      expect(setup!.projects.map(({ id }) => id)).toEqual([project]);
      expect(
        await ok(call(n, "GET", `/next-task?project=${project}`)),
      ).toMatchObject({
        task: { id: own.id },
      });
    });

    it("nothing about it can be changed", async () => {
      for (const { id } of gone()) {
        const version = versionOf(id);
        const match = { "If-Match": String(version) };
        const refused: [string, string, object?][] = [
          ["PATCH", `/tasks/${id}`, { version, title: "X" }],
          ["POST", `/tasks/${id}/comments`, { body: "X" }],
          ["POST", `/tasks/${id}/attachments`, { file: file.id }],
          ["DELETE", `/tasks/${id}`],
          ["DELETE", `/tasks/${id}/projects/${project}`],
          [
            "PATCH",
            `/projects/${project}/tasks/${id}`,
            { version: 1, after: null },
          ],
          ["POST", `/tasks/${id}/claim`, {}],
          ["PUT", `/tasks/${own.id}/blocked-by/${id}`],
          ["POST", `/tasks/${id}/restore`, { version }],
        ];
        for (const [method, path, body] of refused) {
          expect(
            await status(call(n, method, path, body, body ? {} : match)),
            `${method} ${path}`,
          ).toBe(404);
        }
        expect(versionOf(id)).toBe(version);
        // The database refuses on its own as well.
        expect(
          acting(
            n,
            `WITH x AS (UPDATE app.task SET title = 'X' WHERE id = '${id}' RETURNING 1) SELECT count(*) FROM x;
WITH x AS (DELETE FROM app.task_project WHERE task_id = '${id}' RETURNING 1) SELECT count(*) FROM x;
WITH x AS (DELETE FROM app.task_attachment WHERE task_id = '${id}' RETURNING 1) SELECT count(*) FROM x;`,
          ).split("\n"),
        ).toEqual(["0", "0", "0"]);
      }
      expect(await status(call(n, "GET", `/attachments/${attachment}`))).toBe(
        404,
      );
      // Not even what they wrote themselves.
      const comment = `/comments/${comments[n]}`;
      expect(
        await status(call(n, "PATCH", comment, { version: 1, body: "X" })),
      ).toBe(404);
    });

    it("the trash of the project does not have it", async () => {
      const listed = await listTrashedTasks(actor(n), project, {
        limit: 10,
        after: null,
      });
      expect(listed).toMatchObject({ status: "ok", items: [] });
      expect(
        await status(
          call(n, "POST", `/tasks/${trashed.id}/restore`, {
            version: versionOf(trashed.id),
            projectId: project,
          }),
        ),
      ).toBe(404);
    });

    it("the search does not find it", async () => {
      for (const deleted of [undefined, true]) {
        const { items } = await search(actor(n), {
          text: MARK,
          filter: { deleted },
          limit: 20,
          after: null,
          counts: true,
        });
        expect(items.map(({ id }) => id)).toEqual(deleted ? [] : [own.id]);
      }
    });

    it("it notifies nobody and nobody can be mentioned at it", async () => {
      const { items } = await listNotifications(actor(n), {
        limit: 50,
        after: null,
      });
      const text = JSON.stringify(items);
      for (const { id } of gone()) {
        expect(text).not.toContain(id);
        expect(
          sql(
            `SELECT app.hears_of_task('${ids[n]}', '${id}'), app.may_mention('${ids.colleague}', NULL, '${ids[n]}', '${id}', NULL)`,
          ),
        ).toBe("f|f");
        expect(
          acting(
            "colleague",
            `SELECT count(*) FROM app.mentionable_accounts('${id}') m WHERE m = '${ids[n]}';`,
          ),
        ).toBe("0");
        expect(
          sql(
            `SELECT count(*) FROM app.notification WHERE account_id = '${ids[n]}' AND task_id = '${id}' AND event = 'mention'`,
          ),
        ).toBe("0");
      }
    });

    it("nobody writes the description together with them", () => {
      for (const { id } of gone()) expect(live(n, id)).toBe("000");
      expect(live(n, own.id)).toBe("111");
    });

    it("the changes tell of the end at most, and of nothing afterwards", async () => {
      expect(await told(n, ended[n])).toEqual(
        n === "friend"
          ? [{ task: "given", kind: "delete", where: "own", version: null }]
          : [],
      );
    });

    it("the claim and the assignment are over", async () => {
      const id = n === "member" ? taken.id : given.id;
      expect(sql(`SELECT assignee_id FROM app.task WHERE id = '${id}'`)).toBe(
        "",
      );
      const claims = () =>
        sql(`SELECT count(*) FROM app.task_claim WHERE task_id = '${id}'`);
      await waitFor(
        async () => claims(),
        (count) => count === "0",
        30_000,
        200,
      );
      expect(claims()).toBe("0");
      expect(
        await ok(call("owner", "GET", `/tasks/${id}?fields=claim,assignee`)),
      ).toMatchObject({ claim: null, assignee: null });
    });

    it("no token reaches it either", async () => {
      for (const agent of Object.values(agents[n])) {
        for (const { id } of gone()) {
          expect(await status(call(agent, "GET", `/tasks/${id}`))).toBe(404);
          expect(
            await status(
              call(agent, "PATCH", `/tasks/${id}`, {
                version: versionOf(id),
                title: "X",
              }),
            ),
          ).toBe(404);
        }
        const listed = await (
          await call(agent, "GET", `/projects/${project}/tasks`)
        ).text();
        expect(listed).toContain(own.id);
        for (const { id } of gone()) expect(listed).not.toContain(id);
      }
    });

    it("neither its history nor its versions can be read", async () => {
      for (const { id } of gone()) {
        for (const path of ["history", "versions", "versions/1"]) {
          expect(
            await status(call(n, "GET", `/tasks/${id}/${path}`)),
            path,
          ).toBe(404);
        }
        const rows = [
          "task",
          "task_project",
          "task_history",
          "task_version",
          "task_version_actor",
          "task_comment",
          "task_attachment",
          "task_description_head",
          "task_description_change",
          "visible_task",
        ].map(
          (table) =>
            `SELECT count(*) FROM app.${table} WHERE ${/^(visible_)?task$/.test(table) ? "id" : "task_id"} = '${id}';`,
        );
        expect(acting(n, rows.join("\n")).split("\n")).toEqual(
          rows.map(() => "0"),
        );
      }
    });

    it("the export of the workspace leaves it out", async () => {
      const text = await (
        await call(n, "GET", `/workspaces/${ws.own}/export`)
      ).text();
      for (const { id } of [...gone(), trashed]) expect(text).not.toContain(id);
    }, 60_000);
  },
);

describe("what stays in the private project", () => {
  it("an import names nothing of a task that is out of reach, nor imports it again", async () => {
    const created = await ok(
      call("member", "POST", `/projects/${project}/imports`, {
        formatVersion: 1,
        source: "quelle",
        tasks: [
          { id: "1", title: "Noch einmal" },
          { id: "2", title: "Neu" },
        ],
      }),
      201,
    );
    await ok(
      call("member", "POST", `/imports/${created.id}/preview`, undefined, {
        "If-Match": String(created.version),
      }),
    );
    const settled = (state: string) =>
      waitFor(
        async () =>
          sql(
            `SELECT status FROM app.task_import WHERE id = '${created.id}'`,
          ) !== state,
        Boolean,
        90_000,
        200,
      );
    await settled("previewing");
    const shown = async (part: string) => {
      const response = await call(
        "member",
        "GET",
        `/imports/${created.id}/${part}`,
      );
      const text = await response.text();
      expect(response.status, text).toBe(200);
      expect(text).not.toContain(taken.id);
      expect(text).not.toContain("trashed");
      return (JSON.parse(text) as { data: Doc[] }).data;
    };
    expect(
      await shown("preview?fields=id,outcome,taskId,errors&limit=100"),
    ).toEqual([
      {
        id: "1",
        outcome: "invalid",
        taskId: null,
        errors: [{ code: "forbidden", field: null, references: [] }],
      },
      { id: "2", outcome: "new", taskId: null, errors: [] },
    ]);
    const { version } = await ok(
      call("member", "GET", `/imports/${created.id}`),
    );
    await ok(
      call("member", "POST", `/imports/${created.id}/execution`, undefined, {
        "If-Match": String(version),
      }),
    );
    await settled("executing");
    const [refused, made] = await shown("execution?limit=100");
    expect(refused).toMatchObject({
      id: "1",
      result: "rejected",
      taskId: null,
      problems: [{ code: "forbidden", field: null }],
    });
    expect(made).toMatchObject({ id: "2", result: "created" });
    expect(await shown("reconciliation?limit=100")).toMatchObject([
      { id: "1", outcome: "missing", taskId: null },
      { id: "2", outcome: "complete" },
    ]);
    admin(`DELETE FROM app.task WHERE id = '${made!.taskId as string}';`);
  }, 200_000);

  it("a webhook sends no message any more that waited", async () => {
    const hook = randomUUID();
    admin(`INSERT INTO app.webhook (id, workspace_id, project_id, account_id, url, events, secret)
  VALUES ('${hook}', '${ws.own}', '${project}', '${ids.member}', 'https://example.invalid/', '{task.updated}', 'x');
INSERT INTO app.webhook_delivery (webhook_id, workspace_id, event, payload) VALUES ('${hook}', '${ws.own}', 'task.updated',
  jsonb_build_object('data', jsonb_build_object('task', jsonb_build_object('id', '${taken.id}'))));
SELECT app.schedule_webhook('${hook}');`);
    const state = () =>
      sql(
        `SELECT status, attempts, payload IS NULL FROM app.webhook_delivery WHERE webhook_id = '${hook}'`,
      );
    await waitFor(
      async () => state(),
      (now) => !now.startsWith("pending|0"),
      30_000,
      200,
    );
    expect(state()).toBe("canceled|0|t");
    admin(`DELETE FROM app.webhook WHERE id = '${hook}';`);
  });

  it("a file keeps to its place without naming the task that it is attached to", async () => {
    const other = await ok(
      call("member", "POST", `/workspaces/${ws.own}/projects`, {
        name: "Zweites",
        personal: true,
      }),
      201,
    );
    const response = await call("member", "POST", "/files/move", {
      files: [file.id],
      projectId: other.id,
    });
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("file_attached");
    expect(text).not.toContain(taken.id);
    expect(text).not.toContain(MARK);
  });

  it("the team notices nothing of it", async () => {
    for (const { id } of gone()) {
      for (const n of ["owner", "colleague"] as const) {
        expect(
          await ok(
            call(n, "GET", `/tasks/${id}?fields=projects,hiddenProjects`),
          ),
        ).toMatchObject({
          projects: [{ id: team.project }],
          hiddenProjects: 0,
        });
      }
    }
  });
});

describe("a token that is restricted to the private project", () => {
  it("gets nothing about a task of the team, also while its account sees it", async () => {
    expect(
      await addProjectMember(actor("owner"), team.project, teamRole("member")),
    ).toEqual({ status: "added" });
    const from = position();
    const { version } = await ok(
      call("member", "GET", `/projects/${project}/tasks/${taken.id}`),
    );
    await ok(
      call("member", "PATCH", `/projects/${project}/tasks/${taken.id}`, {
        version,
        after: null,
      }),
    );
    // Only the member hears of the new place, in the project where it is.
    expect(await told("member", from)).toEqual([
      expect.objectContaining({ kind: "upsert", where: "own" }),
    ]);
    for (const n of ["friend", "owner", "colleague"] as const) {
      expect(await told(n, from), n).toEqual([]);
    }
    const narrow = sql(
      `SELECT id FROM app.api_token WHERE user_id = '${ids.member}' AND project_ids IS NOT NULL ORDER BY created_at DESC LIMIT 1`,
    );
    const seen = await listChanges(
      { accountId: ids.member, tokenId: narrow },
      ws.own,
      { after: from, limit: 100 },
    );
    expect(seen).toMatchObject({ status: "ok", items: [] });
    expect(
      await status(call(agents.member.own, "GET", `/tasks/${taken.id}`)),
    ).toBe(404);
  });
});

describe("back in the team", () => {
  it("everything is there again, for the invited as well", async () => {
    expect(
      await addProjectMember(actor("owner"), team.project, teamRole("friend")),
    ).toEqual({ status: "added" });
    for (const n of people) {
      const { data } = await ok<{ data: Doc[] }>(
        call(n, "GET", `/projects/${project}/tasks?limit=100`),
      );
      const found = data.map(({ id }) => id);
      for (const { id } of gone()) {
        expect(found, n).toContain(id);
        expect(live(n, id), n).toBe("111");
        await ok(
          call(n, "PATCH", `/tasks/${id}`, {
            version: versionOf(id),
            title: `${MARK} von ${n}`,
          }),
        );
        expect(await status(call(n, "GET", `/tasks/${id}/history`))).toBe(200);
      }
      expect(
        await status(call(agents[n].all, "GET", `/tasks/${taken.id}`)),
      ).toBe(200);
    }
  });

  it("a private task that leaves the team is for the invited again", async () => {
    expect(
      await removeProjectMember(actor("owner"), team.project, ids.friend),
    ).toEqual({ status: "removed" });
    const from = position();
    await ok(
      call(
        "member",
        "DELETE",
        `/tasks/${given.id}/projects/${team.project}`,
        undefined,
        { "If-Match": String(versionOf(given.id)) },
      ),
    );
    expect(await status(call("friend", "GET", `/tasks/${given.id}`))).toBe(200);
    const changes = await told("friend", from);
    expect(changes.length).toBeGreaterThan(0);
    for (const change of changes) {
      expect(change).toMatchObject({
        task: "given",
        kind: "upsert",
        where: "own",
      });
    }
  });
});
