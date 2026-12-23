import { createHash, randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest, type ClientRequest } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createStorageKey } from "@/lib/storage";
import { createApiTokenValue } from "@/lib/tokens/token";
import {
  baseUrl,
  compose,
  filesScanned,
  psql,
  psqlSession,
  waitFor,
} from "./stack";

// Files through the API against the storage of the stack. Everything is created and removed with
// SQL and the cleanup of the worker, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages all projects of the workspace
  "editor", // edits the first project
  "reader", // reads the first project
  "admin", // admin of the workspace with TOTP, no project membership
  "outsider", // admin with TOTP of another workspace, manages a project there
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // the manager, for the second project
const readOnly = createApiTokenValue(); // the editor, reading only
const ws = { own: randomUUID(), other: randomUUID() };
// The third is deleted by a test.
const projects = [randomUUID(), randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");
const MB = 1024 * 1024;

type FileInfo = { id: string; version: number; [key: string]: unknown };
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
const filesOf = (project: string = projects[0]) =>
  `/api/v1/projects/${project}/files`;
const fileUrl = (id: string) => `/api/v1/files/${id}`;
const withName = (url: string, name: string) =>
  `${url}?name=${encodeURIComponent(name)}`;
const sql = (text: string) => psql("postgres", text);

const get = (url: string, who: Who = "editor", init: RequestInit = {}) =>
  fetch(new URL(url, baseUrl), {
    ...init,
    headers: { Authorization: `Bearer ${tokenOf(who)}` },
  });
const post = (
  url: string,
  content: BodyInit,
  who: Who = "editor",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: content,
    ...(content instanceof ReadableStream ? { duplex: "half" } : {}),
  });
async function ok<T = FileInfo>(response: Response, status = 200): Promise<T> {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  return body;
}
async function refusal(response: Response, status: number, code: string) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(body.error.code).toBe(code);
  return body.error;
}
const upload = async (
  name: string,
  content: BodyInit = "Inhalt",
  project?: string,
  who?: Who,
) => ok(await post(withName(filesOf(project), name), content, who), 201);
const addVersion = (file: FileInfo, content: BodyInit, who?: Who, query = "") =>
  post(`${fileUrl(file.id)}/versions${query}`, content, who, {
    "If-Match": String(file.version),
  });
const download = (file: FileInfo, who?: Who, query = "") =>
  get(`${fileUrl(file.id)}/content${query}`, who);
const sha256 = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");

/** Runs in the app container, which has the storage mounted. */
const inApp = (command: string) =>
  compose(["exec", "-T", "app", "sh", "-c", command]).trim();
const storedCount = () => inApp("find /data/files -type f | wc -l");
const isStored = (key: string) =>
  inApp(`test -e '/data/files/${key}' && echo yes || echo no`) === "yes";
const keysOf = (id: string) =>
  sql(
    `SELECT storage_key FROM app.file_version WHERE file_id = '${id}' ORDER BY number`,
  ).split("\n");
/** Everything about files, in the database and in the storage, to show that nothing is left over. */
const state = () =>
  [
    ...["file", "file_version", "file_upload"].map((table) =>
      sql(
        `SELECT coalesce(string_agg(t::text, ';' ORDER BY t::text), '') FROM app.${table} t WHERE workspace_id = '${ws.own}'`,
      ),
    ),
    sql("SELECT count(*) FROM app.file_removal"),
    storedCount(),
  ].join("|");
const scanned = () => filesScanned(ws.own);
/** The state once no virus scan changes it any more. */
const settled = async () => {
  await scanned();
  return state();
};
/** Runs the job of the worker once and waits for its end. */
async function cleanUp(): Promise<void> {
  const id = psql(
    "buketz_app",
    "INSERT INTO job (type) VALUES ('files.cleanup') RETURNING id",
  );
  const status = await waitFor(
    async () => sql(`SELECT status FROM app.job WHERE id = ${id}`),
    (value) => value === "done",
    30_000,
    500,
  );
  expect(status, status === "done" ? "" : diagnosis()).toBe("done");
}
/** What keeps the worker from its jobs. Types and states only, no contents. */
function diagnosis(): string {
  const one = (text: string) => {
    try {
      return sql(text);
    } catch (error) {
      return String(error).slice(0, 300);
    }
  };
  const logs = compose([
    "logs",
    "--no-color",
    "--no-log-prefix",
    "--timestamps",
    "--tail",
    "40",
    "worker",
  ]);
  return [
    `now ${one("SELECT clock_timestamp()")}`,
    "jobs (id type status attempts run_at locked_at)",
    one(`SELECT id, type, status, attempts, run_at::time(0), locked_at::time(0) FROM app.job
          WHERE status = 'running' OR (status = 'queued' AND run_at <= now()) ORDER BY run_at LIMIT 15`),
    "sessions",
    one(`SELECT pid, usename, state, wait_event_type, wait_event, pg_blocking_pids(pid), now() - xact_start, left(regexp_replace(query, '\\s+', ' ', 'g'), 120)
           FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state IS NOT NULL`),
    "versions to scan",
    one(`SELECT scan_state, size, scanned_at IS NULL, scan_tried_at::time(0), count(*) FROM app.file_version
          WHERE scan_state = 'pending' OR scanned_at IS NULL GROUP BY 1, 2, 3, 4 LIMIT 15`),
    "heartbeats",
    one("SELECT * FROM app.worker_heartbeat"),
    "worker",
    logs
      .split("\n")
      .map((line) => line.slice(0, 260))
      .join("\n"),
  ].join("\n");
}

type Raw = {
  request: ClientRequest;
  /** Status and code of the answer, or the error of the connection. */
  answer: Promise<string>;
};
/** An upload whose body the test sends itself. */
function open(
  url: string,
  headers: Record<string, string> = {},
  who: Who = "editor",
): Raw {
  const request = httpRequest(new URL(url, baseUrl), {
    method: "POST",
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
  });
  const answer = new Promise<string>((resolve) => {
    request.on("error", (error) => resolve(error.message));
    request.on("response", (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("end", () =>
        resolve(`${response.statusCode} ${JSON.parse(text).error?.code}`),
      );
      response.on("error", (error) => resolve(error.message));
    });
  });
  return { request, answer };
}
/** The storage key of the only pending upload, once it is there and its content arrives. */
async function pendingKey(): Promise<string> {
  const read = async () =>
    sql(
      `SELECT storage_key FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
    );
  const key = await waitFor(read, (value) => value !== "", 10_000, 100);
  expect(key).toMatch(/^[0-9a-f/]{38}$/);
  return key;
}
const pendingCount = () =>
  sql(`SELECT count(*) FROM app.file_upload WHERE workspace_id = '${ws.own}'`);

beforeAll(async () => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-dateien-${run}@buketz.test', true, ${n === "admin" || n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('x', 'x', '${ids.admin}', true), ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Dateien 1 ${run}'), ('${ws.other}', 'Dateien 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "guest"),
    member(ws.own, "admin", "admin"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ${projects.map((id, i) => `('${id}', '${ws.own}', 'P${i}')`).join(",")}, ('${foreignProject}', '${ws.other}', 'F');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    ...projects.map((id) =>
      projectMember(id, ws.own, "manager", "project_manager"),
    ),
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'dateien ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, read_only, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 'p ${run}', '${limited.hash}', 'p', false, '{}', '{${projects[1]}}'),
  ('${ids.editor}', 'r ${run}', '${readOnly.hash}', 'r', true, NULL, NULL);`,
  );
  expect(out).not.toContain("ERROR");
  // state() counts removals of the whole stack, and tests that ran before leave some behind.
  await cleanUp();
});

afterAll(async () => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
UPDATE app.file_removal SET due_at = now();
SELECT 'left ' || count(*) FROM app.file_version WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
  await cleanUp();
  expect(sql("SELECT count(*) FROM app.file_removal")).toBe("0");
});

// More requests than one token may send in the time the tests take.
beforeEach(() => {
  sql(
    "DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND count > 60",
  );
});

describe("upload and download", () => {
  it("brings back exactly what was sent, also beyond 10 MB", async () => {
    const content = new Uint8Array(randomBytes(12 * MB));
    const file = await upload("Große Datei.bin", content);
    const token = sql(
      `SELECT id FROM app.api_token WHERE token_hash = '${tokens.editor.hash}'`,
    );
    expect(file).toEqual({
      id: file.id,
      projectId: projects[0],
      teamspaceId: null,
      name: "Große Datei.bin",
      contentType: "application/octet-stream",
      size: content.byteLength,
      sha256: sha256(content),
      version: 1,
      scanStatus: "pending",
      finding: null,
      updatedOn: (file.updatedAt as string).slice(0, 10),
      createdBy: ids.editor,
      createdByToken: token,
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      updatedBy: ids.editor,
      updatedByToken: token,
      updatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    await scanned();
    expect(await ok(await get(fileUrl(file.id)))).toEqual({
      ...file,
      scanStatus: "clean",
    });
    expect(await ok(await get(`${fileUrl(file.id)}?fields=name,size`))).toEqual(
      { name: file.name, size: content.byteLength },
    );

    const response = await download(file, "reader");
    expect(response.status).toBe(200);
    expect(response.headers.get("etag")).toBe('"1"');
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(sha256(new Uint8Array(await response.arrayBuffer()))).toBe(
      file.sha256,
    );
    const head = await get(`${fileUrl(file.id)}/content`, "reader", {
      method: "HEAD",
    });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("survives a client that leaves during the download", async () => {
    const file = await upload(
      "Abbruch.bin",
      new Uint8Array(randomBytes(12 * MB)),
    );
    const response = await download(file);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();
    expect((await get(fileUrl(file.id))).status).toBe(200);
    expect(compose(["logs", "--no-color", "app"])).not.toContain(
      "ERR_INVALID_STATE",
    );
  });

  it("keeps an empty file", async () => {
    const file = await upload("leer.txt", "");
    expect(file).toMatchObject({ size: 0, sha256: sha256("") });
    expect(await (await download(file)).text()).toBe("");
  });

  it("adds a version under the same id", async () => {
    const file = await upload("Plan.txt", "eins");
    await scanned();
    const second = await ok(await addVersion(file, "zwei!", "manager"), 201);
    expect(second).toMatchObject({
      id: file.id,
      name: "Plan.txt",
      version: 2,
      size: 5,
      sha256: sha256("zwei!"),
      createdBy: ids.editor,
      updatedBy: ids.manager,
    });
    await scanned();
    const third = await ok(
      await addVersion(second, "drei", "editor", "?name=Neu.txt"),
      201,
    );
    expect(third).toMatchObject({ version: 3, name: "Neu.txt" });
    const response = await download(file);
    expect(response.headers.get("etag")).toBe('"3"');
    expect(await response.text()).toBe("drei");
    // Every version keeps its own content.
    expect(keysOf(file.id).map(isStored)).toEqual([true, true, true]);
  });

  it("does not let two versions overwrite each other", async () => {
    const file = await upload("Wettlauf.txt", "Basis");
    const count = Number(storedCount());
    const answers = await Promise.all(
      ["eins", "zwei"].map((content) => addVersion(file, content)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
    const lost = answers.find(({ status }) => status === 409)!;
    const error = await refusal(lost, 409, "version_conflict");
    expect(error.currentVersion).toBe(2);
    expect(Number(storedCount())).toBe(count + 1);
    expect(pendingCount()).toBe("0");

    const before = await settled();
    await refusal(await addVersion(file, "alt"), 409, "version_conflict");
    await refusal(
      await post(`${fileUrl(file.id)}/versions`, "ohne"),
      400,
      "invalid_request",
    );
    expect(state()).toBe(before);
  });

  it("refuses a name that is none", async () => {
    const before = await settled();
    for (const name of ["", "../x", "a\r\nX-Evil: 1", "x".repeat(256)]) {
      const response = await post(withName(filesOf(), name), "x");
      const error = await refusal(response, 400, "invalid_request");
      expect(error.field).toBe("name");
    }
    await refusal(await post(filesOf(), "x"), 400, "invalid_request");
    expect(state()).toBe(before);
  });

  it("records every version for the members of the project", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    type Page = { data: unknown[]; nextCursor: string };
    const start = async (who: Who) =>
      (await ok<Page>(await get(changes, who))).nextCursor;
    const [reader, admin] = [await start("reader"), await start("admin")];
    const file = await upload("Delta.txt");
    await ok(await addVersion(file, "neu"), 201);
    await scanned();
    const since = async (cursor: string, who: Who) =>
      (await ok<Page>(await get(`${changes}?after=${cursor}`, who))).data;
    const entry = {
      type: "file",
      id: file.id,
      projectId: projects[0],
      kind: "upsert",
    };
    expect(await since(reader, "reader")).toEqual([
      { ...entry, version: 1 },
      { ...entry, version: 2 },
    ]);
    expect(await since(admin, "admin")).toEqual([]);
  });

  it("lists by name, page by page", async () => {
    for (const name of ["b.txt", "A.txt", "c.txt"]) {
      await upload(name, name, projects[1], limited);
    }
    await scanned();
    type Page = { data: FileInfo[]; nextCursor: string | null };
    const list = async (query: string) =>
      ok<Page>(await get(`${filesOf(projects[1])}?${query}`, limited));
    const all = await list("");
    expect(all.data.map(({ name }) => name)).toEqual([
      "A.txt",
      "b.txt",
      "c.txt",
    ]);
    expect(Object.keys(all.data[0]!)).toEqual([
      "id",
      "name",
      "contentType",
      "size",
      "version",
      "scanStatus",
    ]);
    const seen: FileInfo[] = [];
    let cursor = "";
    do {
      const page = await list(`limit=1${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.data);
      cursor = page.nextCursor ?? "";
    } while (cursor);
    expect(seen).toEqual(all.data);
    // The key of the storage is no field of anything.
    await refusal(
      await get(`${filesOf(projects[1])}?fields=storageKey`, limited),
      400,
      "invalid_request",
    );
  });
});

describe("delivery", () => {
  const PNG = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR....", "latin1");

  it("never shows active content inline, whatever it calls itself", async () => {
    const sent = [
      ["seite.html", "<!doctype html><script>alert(1)</script>"],
      ["bild.svg", '<svg xmlns="http://www.w3.org/2000/svg" onload="x()"/>'],
      ["daten.xml", '<?xml version="1.0"?><a/>'],
      ["skript.js", "alert(1)"],
      ["bild.png", "<html><script>alert(1)</script></html>"],
      ["bild.gif", "GIF89a/*<script>alert(1)</script>*/"],
    ] as const;
    const files = [];
    for (const [name, content] of sent) {
      const response = await post(
        withName(filesOf(), name),
        content,
        "editor",
        {
          "Content-Type": name.endsWith("png") ? "image/png" : "text/html",
        },
      );
      files.push(await ok(response, 201));
    }
    await scanned();
    for (const [index, [name, content]] of sent.entries()) {
      const file = files[index]!;
      const response = await download(file, "reader", "?disposition=inline");
      expect(response.headers.get("content-type"), name).toBe(
        "application/octet-stream",
      );
      expect(response.headers.get("content-disposition"), name).toMatch(
        /^attachment;/,
      );
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("content-security-policy")).toContain(
        "sandbox",
      );
      expect(await response.text()).toBe(content);
    }
  });

  it("shows an image inline when asked, whatever it calls itself", async () => {
    const file = await upload("eigentlich.html", PNG);
    expect(file.contentType).toBe("image/png");
    await scanned();
    const inline = await download(file, "reader", "?disposition=inline");
    expect(inline.headers.get("content-type")).toBe("image/png");
    expect(inline.headers.get("content-disposition")).toMatch(/^inline;/);
    expect(inline.headers.get("x-content-type-options")).toBe("nosniff");
    await inline.arrayBuffer();
    const plain = await download(file, "reader");
    expect(plain.headers.get("content-disposition")).toMatch(/^attachment;/);
    await plain.arrayBuffer();
  });

  it("keeps the name out of the header", async () => {
    const file = await upload(`Ü"; filename=x.html`);
    const response = await download(file);
    expect(response.headers.get("content-disposition")).toBe(
      "attachment; filename=\"__; filename=x.html\"; filename*=UTF-8''%C3%9C%22%3B%20filename%3Dx.html",
    );
    await response.arrayBuffer();
  });
});

describe("Idempotency-Key", () => {
  it("makes one file of any number of repetitions", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const count = Number(storedCount());
    const content = new Uint8Array(randomBytes(3 * MB));
    const url = withName(filesOf(), "einmal.bin");
    const send = () => post(url, content, "editor", key);
    const answers = await Promise.all([send(), send(), send()]);
    answers.push(await send());
    const files = await Promise.all(answers.map((a) => ok(a, 201)));
    expect(new Set(files.map((file) => JSON.stringify(file))).size).toBe(1);
    expect(
      sql(
        `SELECT count(*) FROM app.file WHERE project_id = '${projects[0]}' AND name = 'einmal.bin'`,
      ),
    ).toBe("1");
    expect(Number(storedCount())).toBe(count + 1);
    expect(pendingCount()).toBe("0");

    const before = await settled();
    for (const response of [
      await post(url, "anderer Inhalt", "editor", key),
      await post(withName(filesOf(), "anders.bin"), content, "editor", key),
    ]) {
      await refusal(response, 422, "idempotency_key_reused");
    }
    await refusal(
      await fetch(new URL(url, baseUrl), {
        method: "POST",
        headers: { Authorization: `Bearer ${tokens.editor.token}` },
        body: "x",
      }),
      400,
      "idempotency_key_required",
    );
    expect(state()).toBe(before);
  });

  it("lets only one of several contents through", async () => {
    const key = { "Idempotency-Key": randomUUID() };
    const count = Number(storedCount());
    const url = withName(filesOf(), "streit.bin");
    const answers = await Promise.all(
      ["a", "b", "c"].map((content) => post(url, content, "editor", key)),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 422, 422]);
    expect(Number(storedCount())).toBe(count + 1);
    expect(pendingCount()).toBe("0");
  });

  it("repeats a version that is no longer the next one", async () => {
    const file = await upload("Folge.txt", "eins");
    const key = randomUUID();
    const send = (content: string) =>
      post(`${fileUrl(file.id)}/versions`, content, "editor", {
        "If-Match": "1",
        "Idempotency-Key": key,
      });
    const second = await ok(await send("zwei"), 201);
    expect(await ok(await send("zwei"), 201)).toEqual(second);
    await refusal(await send("drei"), 422, "idempotency_key_reused");
    expect(keysOf(file.id)).toHaveLength(2);
  });

  it("repeats a refusal although it would succeed by now", async () => {
    const file = await upload("Zu früh.txt", "eins");
    const key = randomUUID();
    const send = () =>
      post(`${fileUrl(file.id)}/versions`, "drei", "editor", {
        "If-Match": "2",
        "Idempotency-Key": key,
      });
    await refusal(await send(), 409, "version_conflict");
    await ok(await addVersion(file, "zwei"), 201);
    await refusal(await send(), 409, "version_conflict");
    expect(keysOf(file.id)).toHaveLength(2);
  });
});

describe("what does not become a file", () => {
  const url = withName(filesOf(), "nie.bin");
  const limit = 100 * MB;

  it("refuses more than the limit and keeps nothing of it", async () => {
    const before = await settled();
    // Announced: refused before anything is sent.
    const announced = open(url, { "Content-Length": String(limit + 1) });
    announced.request.flushHeaders();
    expect(await announced.answer).toBe("413 too_large");
    announced.request.destroy();
    expect(state()).toBe(before);

    // Not announced: refused by what arrives.
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += MB;
        if (sent > 3 * limit) controller.close();
        else controller.enqueue(new Uint8Array(MB));
      },
    });
    const error = await refusal(await post(url, endless), 413, "too_large");
    expect(error.field).toBe("body");
    expect(sent).toBeLessThan(2 * limit);
    expect(state()).toBe(before);
  });

  it("removes a broken off upload at once, announced or not", async () => {
    const before = await settled();
    for (const headers of [
      {},
      // More than ever comes.
      { "Content-Length": String(5 * MB) },
    ] as Record<string, string>[]) {
      const { request, answer } = open(url, headers);
      request.write(Buffer.alloc(2 * MB));
      await pendingKey();
      request.destroy();
      await answer;
      expect(
        await waitFor(
          async () => state(),
          (now) => now === before,
          10_000,
          200,
        ),
      ).toBe(before);
    }
  });

  it("is not shown to anybody while it is pending", async () => {
    const { request, answer } = open(url);
    request.write("Anfang");
    const key = await pendingKey();
    for (const who of ["editor", "reader", "manager"] as const) {
      const response = await get(`${filesOf()}?limit=100`, who);
      const text = await response.text();
      expect(response.status).toBe(200);
      expect(text).not.toContain("nie.bin");
      expect(text).not.toContain(key);
    }
    request.destroy();
    await answer;
    await waitFor(
      async () => pendingCount(),
      (n) => n === "0",
      10_000,
      200,
    );
    expect(pendingCount()).toBe("0");
  });

  it("asks for the right again at the end", async () => {
    const before = await settled();
    const role = (key: string) =>
      sql(
        `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')
          WHERE project_id = '${projects[0]}' AND user_id = '${ids.editor}'`,
      );
    const { request, answer } = open(url);
    request.write("Anfang");
    await pendingKey();
    role("project_viewer");
    try {
      request.end("Ende");
      expect(await answer).toBe("403 forbidden");
    } finally {
      role("project_editor");
    }
    expect(state()).toBe(before);
  });

  it("cannot be released after the cleanup was faster", async () => {
    const before = await settled();
    const { request, answer } = open(url);
    request.write("Anfang");
    const key = await pendingKey();
    sql(
      `UPDATE app.file_upload SET created_at = now() - interval '25 hours' WHERE storage_key = '${key}'`,
    );
    await cleanUp();
    expect(pendingCount()).toBe("0");
    request.end("Ende");
    expect(await answer).toBe("500 internal");
    expect(sql(`SELECT count(*) FROM app.file WHERE name = 'nie.bin'`)).toBe(
      "0",
    );
    // Here the late content came after its removal. In reality 24 hours lie in between.
    inApp(`rm -f '/data/files/${key}'`);
    expect(state()).toBe(before);
  });
});

describe("cleanup by the worker", () => {
  /** A pending upload as a crashed process leaves it, with content. */
  function abandoned(age: string, project: string = projects[0]): string {
    const key = createStorageKey();
    inApp(
      `mkdir -p "$(dirname '/data/files/${key}')" && echo rest > '/data/files/${key}'`,
    );
    sql(
      `INSERT INTO app.file_upload (storage_key, workspace_id, project_id, created_by, created_at)
       VALUES ('${key}', '${ws.own}', '${project}', '${ids.editor}', now() - interval '${age}')`,
    );
    return key;
  }

  it("removes old pending uploads, but no running one and no file", async () => {
    const file = await upload("bleibt.txt", "bleibt");
    const old = abandoned("25 hours");
    const running = abandoned("23 hours");
    const temporary = `/data/files/.tmp/${randomUUID()}`;
    inApp(
      `mkdir -p /data/files/.tmp && touch -d '2020-01-01 00:00:00' '${temporary}'`,
    );
    await cleanUp();
    expect(isStored(old)).toBe(false);
    expect(isStored(running)).toBe(true);
    expect(inApp(`ls '${temporary}' 2>/dev/null || echo gone`)).toBe("gone");
    expect(
      sql(
        `SELECT storage_key FROM app.file_upload WHERE workspace_id = '${ws.own}'`,
      ),
    ).toBe(running);
    expect(await (await download(file)).text()).toBe("bleibt");

    sql(
      `UPDATE app.file_upload SET created_at = now() - interval '25 hours' WHERE storage_key = '${running}'`,
    );
    await cleanUp();
    expect(isStored(running)).toBe(false);
    expect(sql("SELECT count(*) FROM app.file_removal")).toBe("0");
  });

  it("removes the contents of a deleted project", async () => {
    const kept = await upload("bleibt auch.txt", "bleibt auch");
    const file = await upload("geht.txt", "eins", projects[2], "manager");
    await ok(await addVersion(file, "zwei", "manager"), 201);
    const versions = keysOf(file.id);
    const pending = abandoned("1 hour", projects[2]);
    sql(`DELETE FROM app.project WHERE id = '${projects[2]}'`);
    await cleanUp();
    expect(versions.map(isStored)).toEqual([false, false]);
    // Its upload could still be running, so it waits until that is over.
    expect(isStored(pending)).toBe(true);
    expect(
      sql(
        `SELECT due_at > now() + interval '22 hours' FROM app.file_removal WHERE storage_key = '${pending}'`,
      ),
    ).toBe("t");
    sql(
      `UPDATE app.file_removal SET due_at = now() WHERE storage_key = '${pending}'`,
    );
    await cleanUp();
    expect(isStored(pending)).toBe(false);
    expect(await (await download(kept)).text()).toBe("bleibt auch");
  });
});

describe("rights", () => {
  it("a reader downloads, but uploads nothing", async () => {
    const file = await upload("Lesen.txt", "lesbar");
    const before = await settled();
    expect(await ok(await get(fileUrl(file.id), "reader"))).toEqual({
      ...file,
      scanStatus: "clean",
      // Who worked when stays with those who may edit.
      createdBy: null,
      createdByToken: null,
      createdAt: null,
      updatedBy: null,
      updatedByToken: null,
      updatedAt: null,
    });
    expect(await (await download(file, "reader")).text()).toBe("lesbar");
    const list = await ok<{ data: FileInfo[] }>(
      await get(`${filesOf()}?limit=100&fields=id`, "reader"),
    );
    expect(list.data).toContainEqual({ id: file.id });
    await refusal(
      await post(withName(filesOf(), "x"), "x", "reader"),
      403,
      "forbidden",
    );
    await refusal(await addVersion(file, "x", "reader"), 403, "forbidden");

    // The same for an editor with a token that only reads.
    expect(await (await download(file, readOnly)).text()).toBe("lesbar");
    await refusal(
      await post(withName(filesOf(), "x"), "x", readOnly),
      403,
      "token_read_only",
    );
    await refusal(
      await addVersion(file, "x", readOnly),
      403,
      "token_read_only",
    );
    expect(state()).toBe(before);
  });

  it("without the project it does not exist", async () => {
    const file = await upload("Verborgen.txt");
    const before = await settled();
    for (const who of ["admin", "outsider", limited] as const) {
      for (const response of [
        await get(filesOf(), who),
        await get(fileUrl(file.id), who),
        await download(file, who),
        await download(file, who, "?disposition=inline"),
        await post(withName(filesOf(), "x"), "x", who),
        await addVersion(file, "x", who),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
    expect(state()).toBe(before);
    const anonymous = await fetch(
      new URL(`${fileUrl(file.id)}/content`, baseUrl),
      { redirect: "manual" },
    );
    await refusal(anonymous, 401, "unauthenticated");
    const blind = await fetch(new URL(withName(filesOf(), "x"), baseUrl), {
      method: "POST",
      body: "x",
    });
    await refusal(blind, 401, "unauthenticated");
  });

  it("holds in the database as well", async () => {
    const file = await upload("Datenbank.txt", "eins");
    await ok(await addVersion(file, "zwei"), 201);
    const pending = createStorageKey();
    sql(
      `INSERT INTO app.file_upload (storage_key, workspace_id, project_id, created_by)
       VALUES ('${pending}', '${ws.own}', '${projects[0]}', '${ids.editor}')`,
    );
    const before = await settled();
    const as = (n: Name, statements: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${statements}
COMMIT;`,
      );
    const seen = `SELECT 'sees ' || (SELECT count(*) FROM file_version WHERE file_id = '${file.id}')
  || ' ' || (SELECT count(*) FROM file_upload) || ' ' || (SELECT count(*) FROM file_removal);`;
    for (const [n, counts] of [
      ["editor", "2 1 0"],
      ["manager", "2 0 0"], // a pending upload is only for whoever makes it
      ["reader", "1 0 0"], // earlier versions are history
      ["admin", "0 0 0"],
      ["outsider", "0 0 0"],
    ] as const) {
      expect(as(n, seen), n).toContain(`sees ${counts}`);
    }
    const add = (by: Name, key: string) =>
      `INSERT INTO file_version (file_id, workspace_id, number, name, content_type, size, sha256, storage_key, created_by, scan_state)
VALUES ('${file.id}', '${ws.own}', 3, 'X', 'x', 0, repeat('0', 64), '${key}', '${ids[by]}', 'pending');`;
    const insert = (by: Name) =>
      `INSERT INTO file (workspace_id, project_id, name, created_by, only_for) VALUES ('${ws.own}', '${projects[0]}', 'X', '${ids[by]}', '${ids[by]}');`;
    const begin = (by: Name) =>
      `INSERT INTO file_upload (storage_key, workspace_id, project_id, created_by)
VALUES ('${createStorageKey()}', '${ws.own}', '${projects[0]}', '${ids[by]}');`;
    for (const n of ["reader", "admin", "outsider"] as const) {
      for (const statement of [insert(n), begin(n), add(n, pending)]) {
        expect(as(n, statement), n).toContain("row-level security");
      }
      as(n, "UPDATE file SET name = 'Hacked'; DELETE FROM file_upload;");
    }
    // Not the content of somebody else's upload, nor in somebody else's name, nor without a version.
    expect(as("manager", add("manager", pending))).toContain(
      "row-level security",
    );
    expect(as("editor", add("editor", createStorageKey()))).toContain(
      "row-level security",
    );
    expect(as("editor", begin("manager"))).toContain("row-level security");
    expect(as("editor", insert("editor"))).toContain("foreign key");
    as(
      "editor",
      `UPDATE file_version SET storage_key = '${createStorageKey()}'; DELETE FROM file_version; DELETE FROM file;`,
    );
    expect(state()).toBe(before);
    sql(`DELETE FROM app.file_upload WHERE storage_key = '${pending}'`);
  });
});
