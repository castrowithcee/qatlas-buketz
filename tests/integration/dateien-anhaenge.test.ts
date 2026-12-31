import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { decode } from "@toon-format/toon";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// Files attached to tasks through the API. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const roles = {
  both: { a: "editor", b: "editor", c: "editor" },
  left: { a: "editor" },
  right: { b: "editor" },
  reader: { a: "viewer" },
  mixed: { a: "viewer", b: "editor" }, // edits the task, but only sees the first project
  admin: {}, // admin of the workspace
  outsider: { foreign: "manager" }, // member of another workspace
} as const satisfies Record<string, Partial<Record<Project, string>>>;
type Name = keyof typeof roles;
type Project = "a" | "b" | "c" | "foreign";
const names = Object.keys(roles) as Name[];
const byName = <T>(make: () => T) =>
  Object.fromEntries(names.map((n) => [n, make()])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = {
  ...byName(() => createApiTokenValue()),
  limited: createApiTokenValue(), // both, for the second project only
  readOnly: createApiTokenValue(), // both, reading only
};
type Who = keyof typeof tokens;
const session = randomBytes(24).toString("hex"); // both, in person
let cookie = "";
const ws = { own: randomUUID(), other: randomUUID() };
const projects: Record<Project, string> = {
  a: randomUUID(),
  b: randomUUID(),
  c: randomUUID(),
  foreign: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const sql = (text: string) => psql("postgres", text);

type Task = { id: string; version: number; attachments: Attachment[] };
type Attachment = {
  id: string;
  task: string;
  project: string;
  file: string;
  name: string;
  attachedBy: { type: string; tokenName: string | null };
  attachedAt: string | null;
  [field: string]: unknown;
};
type Page<T> = { data: T[]; nextCursor: string | null };
type Method = "GET" | "POST" | "PUT" | "DELETE";

const send = (
  method: Method,
  url: string,
  who: Who = "both",
  body?: object | string,
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokens[who].token}`,
      ...(typeof body === "object"
        ? { "Content-Type": "application/json" }
        : {}),
      ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
      ...headers,
    },
    body: typeof body === "object" ? JSON.stringify(body) : body,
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
  return body.error as { message: string; field?: string };
}

const taskUrl = (task: { id: string }) => `/api/v1/tasks/${task.id}`;
const listUrl = (task: { id: string }) => `${taskUrl(task)}/attachments`;
const attachmentUrl = ({ id }: { id: string }) => `/api/v1/attachments/${id}`;
const uploadUrl = (task: { id: string }, project: Project, name = "Bild.png") =>
  `${taskUrl(task)}/projects/${projects[project]}/attachments?name=${encodeURIComponent(name)}`;
const PNG = "\x89PNG\r\n\x1a\n0000IHDR";
const png = Buffer.from(PNG, "latin1");

const createTask = async (project: Project = "a") =>
  ok<Task>(
    await send("POST", `/api/v1/projects/${projects[project]}/tasks`, "both", {
      title: "Mit Anhang",
    }),
    201,
  );
/** A task in the first two projects. */
const createShared = async () => {
  const task = await createTask();
  return ok<Task>(
    await send("PUT", `${taskUrl(task)}/projects/${projects.b}`, "both", {
      version: task.version,
    }),
  );
};
const createFile = async (project: Project, name = "Datei.txt") =>
  ok<{ id: string }>(
    await send(
      "POST",
      `/api/v1/projects/${projects[project]}/files?name=${encodeURIComponent(name)}`,
      project === "foreign" ? "outsider" : "both",
      "Inhalt",
    ),
    201,
  );
const upload = async (
  task: Task,
  project: Project = "a",
  who?: Who,
  name?: string,
) =>
  ok<Attachment>(
    await send("POST", uploadUrl(task, project, name), who, "Inhalt"),
    201,
  );
const attach = (task: { id: string }, file: string, who?: Who) =>
  send("POST", listUrl(task), who, { file });
const readTask = async (task: Task, who?: Who) =>
  ok<Task>(await send("GET", taskUrl(task), who));
const listed = async (task: Task, who?: Who, query = "") =>
  ok<Page<Attachment>>(await send("GET", `${listUrl(task)}${query}`, who));
const history = async (task: Task, who?: Who) =>
  (
    await ok<Page<{ field: string; oldValue: unknown; newValue: unknown }>>(
      await send("GET", `${taskUrl(task)}/history?limit=100`, who),
    )
  ).data;
const attachmentEntries = async (task: Task, who?: Who) =>
  (await history(task, who))
    .filter(({ field }) => field === "attachments")
    .map(({ oldValue, newValue }) => ({ oldValue, newValue }));

const changes = `/api/v1/workspaces/${ws.own}/changes`;
const position = async (who: Who) =>
  (await ok<Page<never>>(await send("GET", changes, who))).nextCursor!;
const since = async (cursor: string, who: Who) =>
  (
    await ok<Page<Record<string, unknown>>>(
      await send("GET", `${changes}?limit=100&after=${cursor}`, who),
    )
  ).data;
/** Files, uploads and attachments of the workspace, to show that nothing changed. */
const state = () =>
  ["file", "file_version", "file_upload", "task_attachment"]
    .map((table) =>
      sql(
        `SELECT coalesce(string_agg(t::text, ';' ORDER BY t::text), '') FROM app.${table} t WHERE workspace_id = '${ws.own}'`,
      ),
    )
    .join("|");
const scanned = () => filesScanned(ws.own);
/** The state once no virus scan changes it any more. */
const settled = async () => {
  await scanned();
  return state();
};

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const signature = createHmac("sha256", secret)
    .update(session)
    .digest("base64");
  cookie = `qatlas-one.session_token=${encodeURIComponent(`${session}.${signature}`)}`;
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const owner = (p: Project) => (p === "foreign" ? ws.other : ws.own);
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Konto ${n}', '${n}-anhang-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
  VALUES ('${randomUUID()}', now() + interval '1 hour', '${session}', now(), '${ids.both}');
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Anh 1 ${run}'), ('${ws.other}', 'Anh 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${names.map((n) => `('${n === "outsider" ? ws.other : ws.own}', '${ids[n]}', ${role(n === "admin" ? "admin" : "member")})`).join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${(Object.keys(projects) as Project[]).map((p) => `('${projects[p]}', '${owner(p)}', '${p}')`).join(",")};
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${names
    .flatMap((n) =>
      Object.entries(roles[n]).map(
        ([p, key]) =>
          `('${projects[p as Project]}', '${owner(p as Project)}', '${ids[n]}', ${role(`project_${key}`)})`,
      ),
    )
    .join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids, read_only) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n}', '${tokens[n].hash}', 'p', NULL, NULL, false)`).join(",")},
  ('${ids.both}', 'Agent limited', '${tokens.limited.hash}', 'p', '{}', '{${projects.b}}', false),
  ('${ids.both}', 'Agent readOnly', '${tokens.readOnly.hash}', 'p', NULL, NULL, true);`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(async () => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]::text[]));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});`,
  );
  expect(out).toBe("");
  // The contents go with the job of the worker.
  const job = psql(
    "buketz_app",
    "INSERT INTO job (type) VALUES ('files.cleanup') RETURNING id",
  );
  const status = await waitFor(
    async () => sql(`SELECT status FROM app.job WHERE id = ${job}`),
    (value) => value === "done",
    30_000,
    500,
  );
  expect(status).toBe("done");
});

// More requests than one token may send in the time the tests take.
beforeEach(() => {
  sql(
    "DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND count > 60",
  );
});

describe("a new file", () => {
  it("is stored and attached at once, by the agent and not its account", async () => {
    const task = await createTask();
    const before = await readTask(task);
    const start = await position("reader");
    const key = { "Idempotency-Key": randomUUID() };
    const post = () =>
      fetch(new URL(uploadUrl(task, "a"), baseUrl), {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.both.token}`, ...key },
        body: png,
      });
    const attachment = await ok<Attachment>(await post(), 201);
    expect(attachment).toEqual({
      id: expect.any(String),
      task: task.id,
      project: projects.a,
      file: expect.any(String),
      name: "Bild.png",
      contentType: "image/png",
      size: png.byteLength,
      fileVersion: 1,
      scanStatus: "pending",
      finding: null,
      attachedBy: {
        type: "agent",
        tokenName: "Agent both",
        account: { id: ids.both, name: "Konto both" },
      },
      attachedOn: attachment.attachedAt!.slice(0, 10),
      attachedAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    // A repetition gets the first answer and stores nothing.
    const stored = await settled();
    expect(await ok(await post(), 201)).toEqual(attachment);
    expect(state()).toBe(stored);

    // Task and version stay, only the attachment is new.
    const released = { ...attachment, scanStatus: "clean" };
    const { task: taskId, ...inTask } = released;
    expect(taskId).toBe(task.id);
    expect(await readTask(task)).toEqual({ ...before, attachments: [inTask] });
    expect(await ok(await send("GET", attachmentUrl(attachment)))).toEqual(
      released,
    );
    const content = await send(
      "GET",
      `/api/v1/files/${attachment.file}/content?disposition=inline`,
      "reader",
    );
    expect(content.headers.get("content-disposition")).toMatch(/^inline/);
    expect(Buffer.from(await content.arrayBuffer())).toEqual(png);

    expect(await attachmentEntries(task)).toEqual([
      { oldValue: null, newValue: { file: attachment.file, name: "Bild.png" } },
    ]);
    expect(await since(start, "reader")).toEqual([
      {
        type: "file",
        id: attachment.file,
        projectId: projects.a,
        kind: "upsert",
        version: 1,
      },
      {
        type: "task_attachment",
        id: attachment.id,
        projectId: projects.a,
        kind: "upsert",
        version: null,
      },
    ]);
  });

  it("is attached by a person with a session", async () => {
    const task = await createTask();
    const response = await fetch(new URL(uploadUrl(task, "a"), baseUrl), {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: new URL(baseUrl).origin,
        "Idempotency-Key": randomUUID(),
      },
      body: png,
    });
    expect((await ok<Attachment>(response, 201)).attachedBy).toEqual({
      type: "account",
      tokenName: null,
      account: { id: ids.both, name: "Konto both" },
    });
  });

  it("needs a name and a project of the task", async () => {
    const task = await createTask();
    const before = await settled();
    for (const [url, status, code] of [
      [uploadUrl(task, "a", "x/y"), 400, "invalid_request"],
      [uploadUrl(task, "a").split("?")[0]!, 400, "invalid_request"],
      [uploadUrl(task, "c"), 404, "not_found"], // edited by the account, too
      [uploadUrl(task, "foreign"), 404, "not_found"],
      [uploadUrl({ id: randomUUID() }, "a"), 404, "not_found"],
    ] as const) {
      await refusal(await send("POST", url, "both", "x"), status, code);
    }
    expect(state()).toBe(before);
  });

  it("does not stay when the task leaves the project meanwhile", async () => {
    const task = await createShared();
    const request = httpRequest(new URL(uploadUrl(task, "a"), baseUrl), {
      method: "POST",
      headers: {
        Authorization: `Bearer ${tokens.both.token}`,
        "Idempotency-Key": randomUUID(),
      },
    });
    const status = new Promise<number | undefined>((resolve, reject) => {
      request.on("response", (response) => {
        response.resume();
        resolve(response.statusCode);
      });
      request.on("error", reject);
    });
    const before = await settled();
    const pending = () =>
      sql(
        `SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
      );
    request.write("Anfang");
    expect(
      await waitFor(
        async () => pending(),
        (n) => n === "1",
        10_000,
        100,
      ),
    ).toBe("1");
    await ok(
      await send(
        "DELETE",
        `${taskUrl(task)}/projects/${projects.a}`,
        "both",
        undefined,
        { "If-Match": String(task.version) },
      ),
    );
    request.end("Ende");
    expect(await status).toBe(404);
    expect(state()).toBe(before);
  });
});

describe("an existing file", () => {
  it("is attached once and stays when it is detached", async () => {
    const task = await createTask();
    const file = await createFile("a", "Bericht.pdf");
    await scanned();
    const start = await position("reader");
    const attachment = await ok<Attachment>(await attach(task, file.id), 201);
    expect(attachment).toMatchObject({ file: file.id, name: "Bericht.pdf" });
    expect(await ok(await attach(task, file.id, "left"))).toEqual(attachment);
    expect((await readTask(task)).attachments).toHaveLength(1);

    // Another editor of the project may detach it.
    const detach = () => send("DELETE", attachmentUrl(attachment), "left");
    expect((await detach()).status).toBe(204);
    await refusal(await detach(), 404, "not_found");
    await refusal(
      await send("GET", attachmentUrl(attachment)),
      404,
      "not_found",
    );
    expect(await readTask(task)).toMatchObject({
      version: task.version,
      attachments: [],
    });
    await ok(await send("GET", `/api/v1/files/${file.id}`));
    const value = { file: file.id, name: "Bericht.pdf" };
    expect(await attachmentEntries(task)).toEqual([
      { oldValue: null, newValue: value },
      { oldValue: value, newValue: null },
    ]);
    expect(
      (await since(start, "reader")).map(({ kind, id }) => `${kind} ${id}`),
    ).toEqual([`upsert ${attachment.id}`, `delete ${attachment.id}`]);
  });

  it("has to lie in a project of the task", async () => {
    const task = await createTask();
    const [elsewhere, hidden] = [await createFile("c"), await createFile("b")];
    const foreign = await createFile("foreign");
    const before = await settled();
    expect(
      await refusal(await attach(task, elsewhere.id), 400, "invalid_request"),
    ).toMatchObject({ field: "file" });
    // Hidden, foreign and unknown ones cannot be told apart.
    const answers = [];
    for (const id of [hidden.id, foreign.id, randomUUID()]) {
      answers.push(
        await refusal(await attach(task, id, "left"), 404, "not_found"),
      );
    }
    expect(new Set(answers.map((error) => JSON.stringify(error))).size).toBe(1);
    expect(state()).toBe(before);
  });

  it("is attached and detached in a batch", async () => {
    const task = await createTask();
    const file = await createFile("a");
    const { results } = await ok<{
      results: { status: number; body: Attachment }[];
    }>(
      await send("POST", "/api/v1/batch", "both", {
        operations: [
          { method: "POST", path: listUrl(task), body: { file: file.id } },
        ],
      }),
    );
    expect(results[0]).toMatchObject({ status: 201, body: { file: file.id } });
    const ended = await ok<{ results: { status: number }[] }>(
      await send("POST", "/api/v1/batch", "both", {
        operations: [
          { method: "DELETE", path: attachmentUrl(results[0]!.body) },
        ],
      }),
    );
    expect(ended.results[0]).toMatchObject({ status: 204 });
    expect((await readTask(task)).attachments).toEqual([]);
  });
});

describe("the list of a task", () => {
  it("is paged by name and also comes as TOON", async () => {
    const task = await createTask();
    for (const name of ["c.txt", "a.txt", "B.txt"]) {
      await upload(task, "a", "both", name);
    }
    await scanned();
    // In the task they keep the order in which they were attached.
    expect((await readTask(task)).attachments.map(({ name }) => name)).toEqual([
      "c.txt",
      "a.txt",
      "B.txt",
    ]);
    const first = await listed(task, "reader", "?limit=2");
    expect(first.data.map(({ name }) => name)).toEqual(["a.txt", "B.txt"]);
    expect(Object.keys(first.data[0]!)).toEqual([
      "id",
      "file",
      "name",
      "contentType",
      "size",
      "scanStatus",
      "attachedBy",
    ]);
    const rest = `?limit=2&cursor=${first.nextCursor}`;
    // The last one of a page may be gone by the next.
    await send("DELETE", attachmentUrl(first.data[1]!));
    const second = await listed(task, "reader", rest);
    expect(second.data.map(({ name }) => name)).toEqual(["c.txt"]);
    expect(second.nextCursor).toBeNull();
    const toon = await send(
      "GET",
      `${listUrl(task)}${rest}&format=toon`,
      "reader",
    );
    expect(decode(await toon.text())).toEqual(second);
    await refusal(
      await send("GET", `${listUrl(task)}?fields=storageKey`),
      400,
      "invalid_request",
    );
  });
});

describe("rights", () => {
  it("a reader sees attachments and who made them, but changes none", async () => {
    const task = await createShared();
    const { id } = await upload(task);
    const file = await createFile("a");
    const before = await settled();
    const attachment = await ok<Attachment>(
      await send("GET", attachmentUrl({ id })),
    );
    const seen = { ...attachment, attachedAt: null };
    for (const who of ["reader", "mixed", "readOnly"] as const) {
      const expected = who === "readOnly" ? attachment : seen;
      expect(
        await ok(await send("GET", attachmentUrl(attachment), who)),
      ).toEqual(expected);
      expect((await readTask(task, who)).attachments[0]!.attachedAt).toBe(
        expected.attachedAt,
      );
      expect((await listed(task, who)).data).toHaveLength(1);
      const code = who === "readOnly" ? "token_read_only" : "forbidden";
      for (const response of [
        await send("POST", uploadUrl(task, "a"), who, "x"),
        await attach(task, file.id, who),
        await send("DELETE", attachmentUrl(attachment), who),
      ]) {
        await refusal(response, 403, code);
      }
    }
    // Who may not read the history of the project does not get the time from there either.
    expect(await attachmentEntries(task, "mixed")).toEqual([]);
    expect(state()).toBe(before);
  });

  it("without the project neither the task nor its attachments exist", async () => {
    const task = await createTask();
    const attachment = await upload(task);
    const before = await settled();
    for (const who of ["right", "admin", "outsider", "limited"] as const) {
      for (const response of [
        await send("GET", listUrl(task), who),
        await send("GET", attachmentUrl(attachment), who),
        await send("GET", `/api/v1/files/${attachment.file}/content`, who),
        await send("POST", uploadUrl(task, "a"), who, "x"),
        await attach(task, attachment.file, who),
        await send("DELETE", attachmentUrl(attachment), who),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
    expect(state()).toBe(before);
    const anonymous = await fetch(new URL(uploadUrl(task, "a"), baseUrl), {
      method: "POST",
      body: "x",
    });
    await refusal(anonymous, 401, "unauthenticated");
  });
});

describe("a task in two projects", () => {
  it("tells nothing about attachments in the hidden one", async () => {
    const task = await createShared();
    const others = ["right", "limited"] as const;
    const everything = async (who: Who) =>
      Promise.all(
        [
          taskUrl(task),
          listUrl(task),
          `${taskUrl(task)}/history?limit=100`,
          `/api/v1/projects/${projects.b}/tasks?limit=100&fields=id,version,updatedOn,attachments`,
        ].map(async (url) => (await send("GET", url, who)).text()),
      );
    const before = await Promise.all(others.map(everything));
    const start = await position("right");
    const attachment = await upload(task);
    const file = await createFile("a");
    await scanned();
    const second = await ok<Attachment>(await attach(task, file.id), 201);
    await send("DELETE", attachmentUrl(second));
    expect(await Promise.all(others.map(everything))).toEqual(before);
    for (const who of others) {
      expect(await since(start, who)).toEqual([]);
      const unknown = await refusal(
        await send("GET", attachmentUrl({ id: randomUUID() }), who),
        404,
        "not_found",
      );
      for (const response of [
        await send("GET", attachmentUrl(attachment), who),
        await send("DELETE", attachmentUrl(attachment), who),
        await send("POST", uploadUrl(task, "a"), who, "x"),
      ]) {
        expect(await refusal(response, 404, "not_found")).toEqual(unknown);
      }
    }

    // An attachment in the other project is theirs, and hidden from the first one in turn.
    const own = await upload(task, "b", "right");
    await scanned();
    expect((await readTask(task, "right")).attachments).toMatchObject([
      { id: own.id, project: projects.b },
    ]);
    expect((await readTask(task, "left")).attachments).toMatchObject([
      { id: attachment.id },
    ]);
    expect((await readTask(task)).attachments).toHaveLength(2);
    expect(await attachmentEntries(task, "left")).toHaveLength(3);
    expect(await attachmentEntries(task, "right")).toHaveLength(1);
    expect(await attachmentEntries(task)).toHaveLength(4);
  });

  it("loses those of a project it leaves, the files stay", async () => {
    const task = await createShared();
    const gone = await upload(task);
    const stays = await upload(task, "b");
    await ok(
      await send(
        "DELETE",
        `${taskUrl(task)}/projects/${projects.a}`,
        "both",
        undefined,
        { "If-Match": String(task.version) },
      ),
    );
    const left = await readTask(task);
    expect(left.attachments).toMatchObject([{ id: stays.id }]);
    await ok(await send("GET", `/api/v1/files/${gone.file}`));
    // Coming back does not bring them back.
    await ok(
      await send("PUT", `${taskUrl(task)}/projects/${projects.a}`, "both", {
        version: left.version,
      }),
    );
    expect((await readTask(task)).attachments).toHaveLength(1);
  });
});

describe("a deleted task", () => {
  it("hides its attachments in the trash and never takes the file along", async () => {
    const task = await createTask();
    const attachment = await upload(task);
    const trashed = await ok<Task>(
      await send("DELETE", taskUrl(task), "both", undefined, {
        "If-Match": String(task.version),
      }),
    );
    for (const response of [
      await send("GET", attachmentUrl(attachment)),
      await send("DELETE", attachmentUrl(attachment)),
      await attach(task, attachment.file),
      await send("POST", uploadUrl(task, "a"), "both", "x"),
    ]) {
      await refusal(response, 404, "not_found");
    }
    const restored = await ok<Task>(
      await send("POST", `${taskUrl(task)}/restore`, "both", {
        version: trashed.version,
      }),
    );
    expect(restored.attachments).toMatchObject([{ id: attachment.id }]);
    // As the worker does it, without an account, once the time in the trash is over.
    sql(
      `UPDATE app.task SET deleted_at = now() - interval '31 days' WHERE id = '${task.id}'`,
    );
    psql("buketz_app", `DELETE FROM task WHERE id = '${task.id}'`);
    expect(
      sql(
        `SELECT count(*) FROM app.task_attachment WHERE id = '${attachment.id}'`,
      ),
    ).toBe("0");
    const content = await send(
      "GET",
      `/api/v1/files/${attachment.file}/content`,
    );
    expect(await content.text()).toBe("Inhalt");
  });
});

describe("the database", () => {
  it("holds the same limits itself", async () => {
    const task = await createShared();
    const attachment = await upload(task);
    const [inA, inB, inC] = [
      await createFile("a"),
      await createFile("b"),
      await createFile("c"),
    ];
    const as = (n: Name, statement: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN; SELECT set_config('buketz.acting_account', '${ids[n]}', true);\n${statement}\nCOMMIT;`,
      );
    const insert = (file: string, project: Project) =>
      `INSERT INTO task_attachment (task_id, workspace_id, project_id, file_id, created_by, token_name)
VALUES ('${task.id}', '${ws.own}', '${projects[project]}', '${file}', '${ids.right}', 'falsch');`;
    const before = await settled();
    for (const n of [
      "right",
      "reader",
      "mixed",
      "admin",
      "outsider",
    ] as const) {
      expect(as(n, insert(inA.id, "a")), n).toContain("row-level security");
      as(
        n,
        `DELETE FROM task_attachment WHERE id = '${attachment.id}'; UPDATE task_attachment SET token_name = 'x';`,
      );
    }
    // Neither the project nor the file may be another one than that of the task.
    expect(as("both", insert(inC.id, "c"))).toContain("foreign key");
    expect(as("both", insert(inB.id, "a"))).toContain("foreign key");
    expect(state()).toBe(before);
    for (const [n, count] of [
      ["both", 1],
      ["reader", 1],
      ["mixed", 1],
      ["right", 0],
      ["admin", 0],
      ["outsider", 0],
    ] as const) {
      const seen = as(
        n,
        `SELECT 'sees ' || count(*) FROM task_attachment WHERE id = '${attachment.id}';`,
      );
      expect(seen, n).toContain(`sees ${count}`);
    }
    // Who attached it is not up to the statement.
    expect(
      as(
        "left",
        `${insert(inA.id, "a")}
SELECT 'by ' || (created_by = '${ids.left}') || ' ' || (token_name IS NULL) FROM task_attachment WHERE file_id = '${inA.id}';`,
      ),
    ).toContain("by true true");
    // An entry about an attachment names its project, and only its editors write one.
    const entry = (project: Project | null) =>
      `INSERT INTO task_history (task_id, workspace_id, project_id, field)
VALUES ('${task.id}', '${ws.own}', ${project ? `'${projects[project]}'` : "NULL"}, 'attachments');`;
    expect(as("both", entry(null))).toContain("violates check constraint");
    expect(as("mixed", entry("a"))).toContain("row-level security");
  });
});
