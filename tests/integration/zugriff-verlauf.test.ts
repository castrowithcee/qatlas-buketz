import { randomBytes, randomUUID } from "node:crypto";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Who sees history and earlier versions of a project, through the API with tokens and in the
// database. Everything is created and removed with SQL.
const run = randomBytes(4).toString("hex");
const names = [
  "owner", // of the workspace, member of no project
  "manager", // manages both projects
  "editor", // edits the restricted project only
  "double", // edits both projects
  "member", // member of the workspace without a project
  "reader", // reads the restricted project only
  "keeper", // manages the workspace with a second factor, edits the restricted project
  "outsider", // manages a project of another workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const ws = { own: randomUUID(), other: randomUUID() };
const restricted = randomUUID();
const open = randomUUID();
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Task = { id: string; version: number };

const send = (
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  who: Name,
  body?: object,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: body && JSON.stringify(body),
  });
async function ok<T>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
}

const projectUrl = (id: string) => `/api/v1/projects/${id}`;
const settings = async (who: Name, id = restricted) =>
  ok<{ version: number; historyAccess: string | null }>(
    await send("GET", `${projectUrl(id)}?fields=version,historyAccess`, who),
  );
const set = async (who: Name, historyAccess: string, version?: number) =>
  send("PATCH", projectUrl(restricted), who, {
    version: version ?? (await settings("manager")).version,
    historyAccess,
  });
const restrict = async (value: "editors" | "managers") =>
  ok(await set("manager", value));

/** A task of the restricted project with two versions. */
async function createTask(): Promise<Task> {
  const created = await ok<Task>(
    await send("POST", `${projectUrl(restricted)}/tasks`, "manager", {
      title: "Erste",
    }),
    201,
  );
  return ok<Task>(
    await send("PATCH", `/api/v1/tasks/${created.id}`, "manager", {
      version: created.version,
      title: "Zweite",
    }),
  );
}

/** A page of the restricted project with one version. */
async function createPage(): Promise<string> {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${ws.own}' LIMIT 1`,
  );
  const page = await ok<{ id: string }>(
    await send("POST", `${projectUrl(restricted)}/pages`, "manager", {
      title: "Seite",
      type,
      content: "eins",
    }),
    201,
  );
  await ok(
    await send("POST", `/api/v1/pages/${page.id}/versions`, "manager", {
      name: "a",
    }),
    201,
  );
  return page.id;
}

const taskReads = ({ id }: Task) => [
  `/api/v1/tasks/${id}/history`,
  `/api/v1/tasks/${id}/versions`,
  `/api/v1/tasks/${id}/versions/1`,
  `/api/v1/tasks/${id}/versions/compare?from=1&to=2`,
];
const pageReads = (id: string) => [`/api/v1/pages/${id}/versions`];

async function reaches(who: Name, urls: string[]) {
  for (const url of urls) await ok(await send("GET", url, who));
}
async function refused(who: Name, urls: string[], status = 403) {
  for (const url of urls) {
    await refusal(
      await send("GET", url, who),
      status,
      status === 403 ? "forbidden" : "not_found",
    );
  }
}

/** Rows the runtime role sees in the three tables, for an account that acts in person. */
const rows = (who: Name, task: Task, page: string) =>
  psqlSession(
    "buketz_app",
    `BEGIN; SELECT set_config('buketz.acting_account', '${ids[who]}', true) \\g /dev/null
SELECT (SELECT count(*) > 0 FROM app.task_history WHERE task_id = '${task.id}')::int
  || ',' || (SELECT count(*) > 0 FROM app.task_version WHERE task_id = '${task.id}')::int
  || ',' || (SELECT count(*) > 0 FROM app.page_version WHERE page_id = '${page}')::int;
COMMIT;`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (
    project: string,
    workspace: string,
    n: Name,
    key: "manager" | "editor" | "viewer",
  ) => `('${project}', '${workspace}', '${ids[n]}', ${role(`project_${key}`)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-verlauf-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verlauf 1 ${run}'), ('${ws.other}', 'Verlauf 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["owner", "manager", "editor", "double", "member", "reader", "keeper"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role(n === "owner" ? "owner" : n === "keeper" ? "admin" : "member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${restricted}', '${ws.own}', 'E'), ('${open}', '${ws.own}', 'O'), ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    at(restricted, ws.own, "manager", "manager"),
    at(open, ws.own, "manager", "manager"),
    at(restricted, ws.own, "editor", "editor"),
    at(restricted, ws.own, "double", "editor"),
    at(open, ws.own, "double", "editor"),
    at(foreignProject, ws.other, "outsider", "manager"),
    at(restricted, ws.own, "reader", "viewer"),
    at(restricted, ws.own, "keeper", "editor"),
  ].join(",")};
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.keeper}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.keeper}', true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'verlauf ${n} ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).not.toContain("ERROR");
});

describe("rights", () => {
  it("restricts history and versions to managers and owners at once, and opens again", async () => {
    const task = await createTask();
    const page = await createPage();
    const reads = [...taskReads(task), ...pageReads(page)];
    await reaches("editor", reads);

    await restrict("managers");
    await refused("editor", reads);
    await refusal(
      await send(
        "POST",
        `/api/v1/tasks/${task.id}/versions/1/restore`,
        "editor",
        { version: task.version },
      ),
      403,
      "forbidden",
    );
    await reaches("manager", reads);
    await reaches("owner", reads);
    await refused("member", reads, 404);
    await refused("outsider", reads, 404);
    expect(rows("editor", task, page)).toBe("0,0,0");
    expect(rows("manager", task, page)).toBe("1,1,1");
    expect(rows("owner", task, page)).toBe("1,1,1");
    expect(rows("member", task, page)).toBe("0,0,0");
    expect(rows("outsider", task, page)).toBe("0,0,0");
    // Every other right stays.
    await ok(await send("GET", `/api/v1/tasks/${task.id}`, "editor"));
    await ok(
      await send("PATCH", `/api/v1/tasks/${task.id}`, "editor", {
        version: task.version,
        title: "Dritte",
      }),
    );

    await restrict("editors");
    await reaches("editor", reads);
    expect(rows("editor", task, page)).toBe("1,1,1");
  });

  it("lets only managers and owners see and change the setting", async () => {
    const { version } = await settings("manager");
    expect((await settings("owner")).historyAccess).toBe("editors");
    expect((await settings("editor")).historyAccess).toBeNull();
    await refusal(await set("editor", "managers", version), 403, "forbidden");
    await refusal(await set("member", "managers", version), 404, "not_found");
    await refusal(await set("outsider", "managers", version), 404, "not_found");
    await ok(await set("owner", "managers", version));
    expect(await settings("manager")).toMatchObject({
      historyAccess: "managers",
      version: version + 1,
    });
    await refusal(
      await set("manager", "editors", version),
      409,
      "version_conflict",
    );
    await restrict("editors");
  });
});

describe("several projects", () => {
  it("needs the right in one of them, and a restriction in another does not take it", async () => {
    const task = await createTask();
    expect(
      psqlSession(
        "postgres",
        `INSERT INTO app.task_project (task_id, project_id, workspace_id) VALUES ('${task.id}', '${open}', '${ws.own}');`,
      ),
    ).not.toContain("ERROR");
    await restrict("managers");
    await reaches("double", taskReads(task));
    await refused("editor", taskReads(task));
    await restrict("editors");
    await reaches("editor", taskReads(task));
  });
});

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{4}-\d{2}-\d{2}T.*Z$/;
/** What a task or page tells about who worked when, to whoever may not see it. */
const HIDDEN = {
  createdBy: null,
  createdByToken: null,
  createdAt: null,
  updatedAt: null,
};
const TASK_HIDDEN_FIELDS = `createdOn,updatedOn,${Object.keys(HIDDEN).join(",")}`;
const HIDDEN_PAGE = { ...HIDDEN, updatedBy: null, updatedByToken: null };
const PAGE_HIDDEN_FIELDS = `createdOn,updatedOn,${Object.keys(HIDDEN_PAGE).join(",")}`;
const dated = (hidden: object) => ({
  ...hidden,
  createdOn: expect.stringMatching(DATE),
  updatedOn: expect.stringMatching(DATE),
});

type Listed = { data: Record<string, unknown>[]; nextCursor: string | null };
const cursorKey = (cursor: string | null) =>
  JSON.parse(Buffer.from(cursor!, "base64url").toString()).key;

describe("without the history", () => {
  it("tells readers and editors only dates, on every way to read", async () => {
    const task = await createTask();
    await createTask();
    const page = await createPage();
    await restrict("managers");
    for (const who of ["reader", "editor"] as const) {
      const one = `/api/v1/tasks/${task.id}`;
      const fields = TASK_HIDDEN_FIELDS;
      expect(await ok(await send("GET", one, who))).toMatchObject(
        dated(HIDDEN),
      );
      expect(
        await ok(await send("GET", `${one}?fields=${fields}`, who)),
      ).toEqual(dated(HIDDEN));
      const lists = [
        `${projectUrl(restricted)}/tasks`,
        `/api/v1/workspaces/${ws.own}/tasks`,
      ];
      for (const url of lists) {
        for (const sort of ["createdAt", "updatedAt"]) {
          const listed = await ok<Listed>(
            await send(
              "GET",
              `${url}?fields=${fields}&sort=${sort}&limit=1`,
              who,
            ),
          );
          expect(listed.data, url).toEqual([dated(HIDDEN)]);
          // Nothing for the order of creation, else days since 1970.
          const key = cursorKey(listed.nextCursor);
          if (sort === "createdAt") expect(key).toBeNull();
          else expect(key).toMatch(/^\d{5}$/);
          const next = await ok<Listed>(
            await send(
              "GET",
              `${url}?fields=${fields}&sort=${sort}&limit=1&cursor=${listed.nextCursor}`,
              who,
            ),
          );
          expect(next.data).toEqual([dated(HIDDEN)]);
        }
        const toon = await send(
          "GET",
          `${url}?fields=${fields}&format=toon`,
          who,
        );
        expect(toon.status).toBe(200);
        const { data } = decode(await toon.text()) as Listed;
        for (const entry of data) expect(entry).toEqual(dated(HIDDEN));
      }

      const read = `/api/v1/pages/${page}`;
      expect(await ok(await send("GET", read, who))).toMatchObject(
        dated(HIDDEN_PAGE),
      );
      expect(
        await ok(
          await send("GET", `${read}?fields=${PAGE_HIDDEN_FIELDS}`, who),
        ),
      ).toEqual(dated(HIDDEN_PAGE));
      const pages = await ok<Listed>(
        await send(
          "GET",
          `${projectUrl(restricted)}/pages?fields=${PAGE_HIDDEN_FIELDS}`,
          who,
        ),
      );
      for (const entry of pages.data) {
        expect(entry).toEqual(dated(HIDDEN_PAGE));
      }
    }
    // The answers to writes read the task the same way.
    const batch = await ok<{ results: { body: object }[] }>(
      await send("POST", "/api/v1/batch", "editor", {
        operations: [
          {
            method: "PATCH",
            path: `/api/v1/tasks/${task.id}`,
            body: { version: task.version, title: "Dritte" },
          },
        ],
      }),
    );
    expect(batch.results[0]!.body).toMatchObject(dated(HIDDEN));
    expect(
      await ok(await send("GET", `/api/v1/tasks/${task.id}`, "manager")),
    ).toMatchObject({ createdAt: expect.stringMatching(TIME) });
    await restrict("editors");
  });

  it("tells only dates about what is in the trash", async () => {
    const tasks = [await createTask(), await createTask()];
    const pages = [await createPage(), await createPage()];
    for (const { id, version } of tasks) {
      await ok(
        await send("DELETE", `/api/v1/tasks/${id}`, "manager", undefined, {
          "If-Match": `"${version}"`,
        }),
      );
    }
    for (const id of pages) {
      const { version } = await ok<{ version: number }>(
        await send("GET", `/api/v1/pages/${id}`, "manager"),
      );
      await ok(
        await send("DELETE", `/api/v1/pages/${id}`, "manager", undefined, {
          "If-Match": `"${version}"`,
        }),
      );
    }
    await restrict("managers");
    for (const kind of ["tasks", "pages"]) {
      const url = `${projectUrl(restricted)}/trash/${kind}?limit=1`;
      const seen = await ok<Listed>(await send("GET", url, "editor"));
      expect(seen.data[0]).toMatchObject({
        deletedAt: null,
        deletedBy: null,
        deletedOn: expect.stringMatching(DATE),
        restorableUntil: expect.stringMatching(/T00:00:00\.000Z$/),
      });
      expect(cursorKey(seen.nextCursor)).toMatch(/^\d{5}$/);
      const next = await ok<Listed>(
        await send("GET", `${url}&cursor=${seen.nextCursor}`, "editor"),
      );
      expect(next.data).toHaveLength(1);
      expect(next.data[0]!.id).not.toBe(seen.data[0]!.id);
      await refusal(await send("GET", url, "reader"), 403, "forbidden");
      const full = await ok<Listed>(await send("GET", url, "manager"));
      expect(full.data[0]).toMatchObject({
        deletedAt: expect.stringMatching(TIME),
        deletedBy: expect.objectContaining({ type: "agent" }),
      });
    }

    // The search over the trash follows the same rule, person filter and cursor included.
    const found = `/api/v1/search?state=deleted&place=${restricted}&fields=id,updatedAt,person,deletion`;
    type Hits = Listed & { data: { deletion: object }[] };
    const search = async (who: Name, more = "") =>
      ok<Hits>(await send("GET", `${found}${more}`, who));
    const first = await search("editor", "&limit=1");
    expect(first.data[0]).toMatchObject({
      updatedAt: null,
      person: null,
      deletion: {
        deletedAt: null,
        deletedBy: null,
        deletedOn: expect.stringMatching(DATE),
        restorableUntil: expect.stringMatching(/T00:00:00\.000Z$/),
      },
    });
    const cursor = Buffer.from(first.nextCursor!, "base64url").toString();
    expect(cursor).toMatch(/T00:00:00\.000000Z/);
    const reached = new Set<unknown>();
    let after: string | null = null;
    do {
      const part: Hits = await search(
        "editor",
        `&limit=1${after ? `&cursor=${after}` : ""}`,
      );
      for (const { id } of part.data) reached.add(id);
      after = part.nextCursor;
    } while (after);
    expect([...reached].sort()).toEqual(
      [...tasks.map(({ id }) => id), ...pages].sort(),
    );
    const byManager = `&person=${ids.manager}`;
    expect((await search("editor", byManager)).data).toEqual([]);
    const known = await search("manager", byManager);
    expect(known.data).toHaveLength(4);
    expect(known.data[0]!.deletion).toMatchObject({
      deletedAt: expect.stringMatching(TIME),
      deletedBy: expect.objectContaining({ type: "agent" }),
    });
    await restrict("editors");
  });
});

describe("groups in a restricted project", () => {
  it("lets an editor who manages members give what an editor has", async () => {
    const [editors, managers] = [randomUUID(), randomUUID()];
    const give = (group: string, key: string) =>
      `INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${group}', '${ws.own}', '${key} ${run}');
INSERT INTO app.place_group (place_id, workspace_id, kind, group_id, role_id) SELECT '${restricted}', '${ws.own}', 'project', '${group}', id FROM app.role WHERE workspace_id IS NULL AND key = '${key}';`;
    expect(
      psqlSession(
        "postgres",
        `${give(editors, "project_editor")}\n${give(managers, "project_manager")}`,
      ),
    ).not.toContain("ERROR");
    await restrict("managers");
    const fill = (group: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids.keeper}', true) \\g /dev/null
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ('${group}', '${ws.own}', '${ids.member}');
COMMIT;`,
      );
    expect(fill(managers)).toContain("row-level security");
    expect(fill(editors)).not.toContain("ERROR");
    await restrict("editors");
  });
});
