import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, psql, psqlSession } from "./stack";

// Documents and their versions through the API. Everything is created and removed with SQL, so the
// stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both projects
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
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const foreignProject = randomUUID();
const type = {
  plan: randomUUID(),
  note: randomUUID(),
  inactive: randomUUID(),
  foreign: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Doc = { id: string; version: number; [key: string]: unknown };
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
const documentsOf = (project: string = projects[0]) =>
  `/api/v1/projects/${project}/documents`;
const documentUrl = (id: string) => `/api/v1/documents/${id}`;

const get = (
  url: string,
  who: Who = "editor",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokenOf(who)}`, ...headers },
  });
const send = (
  method: "POST" | "PATCH",
  url: string,
  body: object,
  who: Who = "editor",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Content-Type": "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: JSON.stringify(body),
  });
async function ok<T = Doc>(response: Response, status = 200): Promise<T> {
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
const create = async (body: object = {}, project?: string, who?: Who) =>
  ok(
    await send(
      "POST",
      documentsOf(project),
      { title: "Plan", type: type.plan, ...body },
      who,
    ),
    201,
  );
const change = async (doc: Doc, body: object, who?: Who) =>
  ok(
    await send(
      "PATCH",
      documentUrl(doc.id),
      { version: doc.version, ...body },
      who,
    ),
  );
type Page = { data: Doc[]; nextCursor: string | null };
/** Everything about documents in the workspace, to show that a refusal changed nothing. */
const state = () =>
  psql(
    "postgres",
    `SELECT ${["document", "document_version"]
      .map(
        (table) =>
          `(SELECT coalesce(string_agg(t::text, ';' ORDER BY t::text), '') FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );
const versions = (id: string) =>
  psql(
    "postgres",
    `SELECT number || ' ' || title || ' ' || content || ' ' || created_by || ' ' || coalesce(created_by_token::text, '-')
       FROM app.document_version WHERE document_id = '${id}' ORDER BY number`,
  ).split("\n");
const tokenId = (hash: string) =>
  psql("postgres", `SELECT id FROM app.api_token WHERE token_hash = '${hash}'`);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const projectMember = (id: string, workspace: string, n: Name, key: string) =>
    `('${id}', '${workspace}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-wissen-${run}@buketz.test', true, ${n === "admin" || n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('x', 'x', '${ids.admin}', true), ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Wissen 1 ${run}'), ('${ws.other}', 'Wissen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "guest"),
    member(ws.own, "admin", "admin"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${projects[0]}', '${ws.own}', 'A'), ('${projects[1]}', '${ws.own}', 'B'), ('${foreignProject}', '${ws.other}', 'C');
INSERT INTO app.project_member (project_id, workspace_id, user_id, role_id) VALUES
  ${[
    projectMember(projects[0], ws.own, "manager", "project_manager"),
    projectMember(projects[1], ws.own, "manager", "project_manager"),
    projectMember(projects[0], ws.own, "editor", "project_editor"),
    projectMember(projects[0], ws.own, "reader", "project_viewer"),
    projectMember(foreignProject, ws.other, "outsider", "project_manager"),
  ].join(",")};
INSERT INTO app.document_type (id, workspace_id, name, position, active) VALUES
  ('${type.plan}', '${ws.own}', 'Plan', 2, true), ('${type.note}', '${ws.own}', 'Notizen', 3, true),
  ('${type.inactive}', '${ws.own}', 'Alt', 4, false), ('${type.foreign}', '${ws.other}', 'Fremd', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'wissen ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 'p ${run}', '${limited.hash}', 'p', '{}', '{${projects[1]}}');`,
  );
  expect(out).not.toContain("ERROR");
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}));
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.document_version WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("documents and versions", () => {
  it("creates a document and reads it as JSON and as Markdown", async () => {
    const content = "Text mit 'Anführung'\n\n- eins\n";
    const doc = await create({ title: "  Ein \n Plan ", content });
    const token = tokenId(tokens.editor.hash);
    expect(doc).toEqual({
      id: doc.id,
      projectId: projects[0],
      title: "Ein Plan",
      type: type.plan,
      version: 1,
      updatedOn: (doc.updatedAt as string).slice(0, 10),
      createdBy: ids.editor,
      createdByToken: token,
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
      updatedBy: ids.editor,
      updatedByToken: token,
      updatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(await ok(await get(documentUrl(doc.id)))).toEqual({
      ...doc,
      content,
    });
    expect(
      await ok(await get(`${documentUrl(doc.id)}?fields=title,version`)),
    ).toEqual({ title: "Ein Plan", version: 1 });

    for (const response of [
      await get(`${documentUrl(doc.id)}?format=markdown`),
      await get(documentUrl(doc.id), "reader", { Accept: "text/markdown" }),
    ]) {
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "text/markdown; charset=utf-8",
      );
      expect(response.headers.get("etag")).toBe('"1"');
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe(`# Ein Plan\n\n${content}`);
    }
    const json = await get(`${documentUrl(doc.id)}?format=json`, "editor", {
      Accept: "text/markdown",
    });
    expect((await ok(json)).content).toBe(content);
  });

  it("adds a version per change, with account and token", async () => {
    const doc = await create({ content: "alt" });
    const changed = await change(doc, { content: "neu" }, "manager");
    expect(changed).toMatchObject({
      version: 2,
      createdBy: ids.editor,
      updatedBy: ids.manager,
      updatedByToken: tokenId(tokens.manager.hash),
    });
    const retyped = await change(changed, { type: type.note, title: "Neu" });
    expect(retyped).toMatchObject({ version: 3, title: "Neu" });
    // What is already there adds no version.
    expect(
      await change(retyped, { type: type.note, title: " Neu", content: "neu" }),
    ).toEqual(retyped);
    const editorToken = tokenId(tokens.editor.hash);
    expect(versions(doc.id)).toEqual([
      `1 Plan alt ${ids.editor} ${editorToken}`,
      `2 Plan neu ${ids.manager} ${tokenId(tokens.manager.hash)}`,
      `3 Neu neu ${ids.editor} ${editorToken}`,
    ]);
  });

  it("does not let two changes of the same version overwrite each other", async () => {
    const doc = await create({ content: "Basis" });
    const answers = await Promise.all(
      ["eins", "zwei"].map((content) =>
        send("PATCH", documentUrl(doc.id), { version: 1, content }),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const won = answers[0]!.status === 200 ? "eins" : "zwei";
    const lost = answers.find(({ status }) => status === 409)!;
    const error = await refusal(lost, 409, "version_conflict");
    expect(error.currentVersion).toBe(2);
    expect((await ok(await get(documentUrl(doc.id)))).content).toBe(won);
    expect(versions(doc.id)).toHaveLength(2);

    // The ETag of the Markdown answer works as If-Match.
    const etag = (
      await get(`${documentUrl(doc.id)}?format=markdown`)
    ).headers.get("etag")!;
    const next = await send(
      "PATCH",
      documentUrl(doc.id),
      { content: "drei" },
      "editor",
      { "If-Match": etag },
    );
    expect((await ok(next)).version).toBe(3);
    await refusal(
      await send("PATCH", documentUrl(doc.id), { content: "vier" }),
      400,
      "invalid_request",
    );
  });

  it("repeats with the same key without a second version", async () => {
    const doc = await create();
    const key = { "Idempotency-Key": randomUUID() };
    const body = { version: 1, content: "einmal" };
    const url = documentUrl(doc.id);
    const first = await ok(await send("PATCH", url, body, "editor", key));
    expect(await ok(await send("PATCH", url, body, "editor", key))).toEqual(
      first,
    );
    expect(versions(doc.id)).toHaveLength(2);
  });

  it("refuses what is not valid, naming the field", async () => {
    const doc = await create();
    const before = state();
    for (const [field, value, status, code] of [
      ["title", " ", 400, "invalid_request"],
      ["title", "x".repeat(201), 400, "invalid_request"],
      ["type", type.inactive, 400, "invalid_request"],
      ["type", type.foreign, 400, "invalid_request"],
      ["content", "a\u0000b", 400, "invalid_request"],
      ["content", "ä".repeat(500_001), 413, "too_large"],
    ] as const) {
      for (const response of [
        await send("POST", documentsOf(), {
          title: "X",
          type: type.plan,
          [field]: value,
        }),
        await send("PATCH", documentUrl(doc.id), {
          version: 1,
          [field]: value,
        }),
      ]) {
        const error = await refusal(response, status, code);
        expect(error.field).toBe(field);
        expect(error.next).not.toBe("");
      }
    }
    expect(state()).toBe(before);
    const full = await change(doc, { content: "x".repeat(1_000_000) });
    expect(full.version).toBe(2);
  });

  it("keeps a type that became inactive", async () => {
    const own = randomUUID();
    psql(
      "postgres",
      `INSERT INTO app.document_type (id, workspace_id, name, position) VALUES ('${own}', '${ws.own}', 'Kurz', 9)`,
    );
    const doc = await create({ type: own });
    psql(
      "postgres",
      `UPDATE app.document_type SET active = false WHERE id = '${own}'`,
    );
    const kept = await change(doc, { type: own, content: "geht" });
    expect(kept).toMatchObject({ type: own, version: 2 });
  });

  it("records every version for the members of the project", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const start = async (who: Who) =>
      (await ok<Page>(await get(changes, who))).nextCursor;
    const [reader, admin] = [await start("reader"), await start("admin")];
    const doc = await create({ title: "Delta" });
    await change(await change(doc, { content: "x" }), { content: "x" });
    const entry = {
      type: "document",
      id: doc.id,
      projectId: projects[0],
      kind: "upsert",
    };
    const since = async (cursor: string | null, who: Who) =>
      (await ok<Page>(await get(`${changes}?after=${cursor}`, who))).data;
    expect(await since(reader, "reader")).toEqual([
      { ...entry, version: 1 },
      { ...entry, version: 2 },
    ]);
    expect(await since(admin, "admin")).toEqual([]);
  });
});

describe("rights", () => {
  it("a reader reads the current version, but changes nothing", async () => {
    const doc = await change(await create({ content: "alt" }), {
      content: "neu",
    });
    const before = state();
    expect(await ok(await get(documentUrl(doc.id), "reader"))).toEqual({
      ...doc,
      content: "neu",
      // Who worked when stays with those who may edit.
      createdBy: null,
      createdByToken: null,
      createdAt: null,
      updatedBy: null,
      updatedByToken: null,
      updatedAt: null,
    });
    const body = { title: "X", type: type.plan };
    await refusal(
      await send("POST", documentsOf(), body, "reader"),
      403,
      "forbidden",
    );
    await refusal(
      await send(
        "PATCH",
        documentUrl(doc.id),
        { version: 2, title: "X" },
        "reader",
      ),
      403,
      "forbidden",
    );
    expect(state()).toBe(before);
  });

  it("without the project it does not exist", async () => {
    const doc = await create();
    const before = state();
    const body = { title: "X", type: type.plan };
    for (const who of ["admin", "outsider", limited] as const) {
      for (const response of [
        await get(documentUrl(doc.id), who),
        await get(`${documentUrl(doc.id)}?format=markdown`, who),
        await get(documentsOf(), who),
        await send("POST", documentsOf(), body, who),
        await send(
          "PATCH",
          documentUrl(doc.id),
          { version: 1, title: "X" },
          who,
        ),
      ]) {
        await refusal(response, 404, "not_found");
      }
    }
    expect(state()).toBe(before);
  });

  it("holds in the database as well", async () => {
    const doc = await change(await create({ content: "alt" }), {
      content: "neu",
    });
    const before = state();
    const as = (n: Name, sql: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${sql}
COMMIT;`,
      );
    const seen = `SELECT 'sees ' || count(*) FROM document_version WHERE document_id = '${doc.id}';`;
    for (const [n, count] of [
      ["editor", 2],
      ["reader", 1], // earlier versions are history
      ["admin", 0],
      ["outsider", 0],
    ] as const) {
      expect(as(n, seen), n).toContain(`sees ${count}`);
    }
    const id = randomUUID();
    const insert = (by: Name) =>
      `INSERT INTO document (id, workspace_id, project_id, title, type_id, created_by)
VALUES ('${id}', '${ws.own}', '${projects[0]}', 'X', '${type.plan}', '${ids[by]}');`;
    const version = (by: Name) =>
      `INSERT INTO document_version (document_id, workspace_id, number, title, type_id, content, created_by)
VALUES ('${doc.id}', '${ws.own}', 3, 'X', '${type.plan}', '', '${ids[by]}');`;
    for (const n of ["reader", "admin", "outsider"] as const) {
      expect(as(n, insert(n)), n).toContain("row-level security");
      expect(as(n, version(n)), n).toContain("row-level security");
      as(n, "UPDATE document SET title = 'Hacked';");
    }
    // None in the name of somebody else, no document without its version.
    expect(as("editor", insert("manager"))).toContain("row-level security");
    expect(as("editor", version("manager"))).toContain("row-level security");
    expect(as("editor", insert("editor"))).toContain("foreign key");
    // Not even an editor rewrites a version.
    as(
      "editor",
      "UPDATE document_version SET content = 'Hacked'; DELETE FROM document_version; DELETE FROM document;",
    );
    expect(state()).toBe(before);
  });
});

describe("list", () => {
  it("is sorted by title, filtered by type and paged", async () => {
    const list = async (query = "") =>
      ok<Page>(await get(`${documentsOf(projects[1])}?${query}`, limited));
    const made: Record<string, Doc> = {};
    for (const [title, kind] of [
      ["b", type.plan],
      ["A", type.note],
      ["c", type.plan],
      [`${"Ü".repeat(199)}x`, type.note],
    ] as const) {
      made[title] = await create({ title, type: kind }, projects[1], limited);
    }
    const all = await list();
    expect(all.data.map(({ title }) => (title as string)[0])).toEqual([
      "A",
      "b",
      "c",
      "Ü",
    ]);
    expect(all.data[0]).toEqual({
      id: made.A!.id,
      title: "A",
      type: type.note,
      version: 1,
    });
    const plans = await list(`type=${type.plan}`);
    expect(plans.data.map(({ title }) => title)).toEqual(["b", "c"]);
    expect((await list(`type=${type.plan},${type.note}`)).data).toHaveLength(4);

    const seen: unknown[] = [];
    let cursor = "";
    do {
      const page = await list(`limit=1${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.data);
      cursor = page.nextCursor ?? "";
    } while (cursor);
    expect(seen).toEqual(all.data);

    for (const bad of ["fields=content", "type=x"]) {
      await refusal(
        await get(`${documentsOf(projects[1])}?${bad}`, limited),
        400,
        "invalid_request",
      );
    }
    const toon = await get(`${documentsOf(projects[1])}?format=toon`, limited);
    expect(await toon.text()).toContain("data[4]{id,title,type,version}:");
  });
});
// repeat evidence
