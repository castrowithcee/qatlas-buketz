import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Pages and their versions in projects and teamspaces, through the API and in the database.
// Everything is created and removed with SQL, so the stack stays free of test data.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages both projects and both teamspaces
  "editor", // edits the first project and the first teamspace
  "reader", // reads the first project and the first teamspace
  "admin", // admin of the workspace with TOTP, no membership in a place
  "outsider", // admin of another workspace, manages a project there
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const limited = createApiTokenValue(); // the manager, for the second project
const oneTeamspace = createApiTokenValue(); // the manager, for the first teamspace
const ws = { own: randomUUID(), other: randomUUID() };
const projects = [randomUUID(), randomUUID()] as const;
const teamspaces = [randomUUID(), randomUUID()] as const;
const archived = randomUUID(); // an archived project of the manager
const foreignProject = randomUUID();
const type = {
  plan: randomUUID(),
  note: randomUUID(),
  inactive: randomUUID(),
  foreign: randomUUID(),
};
/** What the types became. */
const label = { plan: randomUUID(), note: randomUUID() };
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Doc = {
  id: string;
  version: number;
  revision: number;
  [key: string]: unknown;
};
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
const inProject = (id: string = projects[0]) => `/api/v1/projects/${id}/pages`;
const inTeamspace = (id: string = teamspaces[0]) =>
  `/api/v1/teamspaces/${id}/pages`;
const pageUrl = (id: string) => `/api/v1/pages/${id}`;
const contentUrl = (id: string) => `${pageUrl(id)}/content`;

const get = (
  url: string,
  who: Who = "editor",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    headers: { Authorization: `Bearer ${tokenOf(who)}`, ...headers },
  });
const send = (
  method: "POST" | "PATCH" | "PUT",
  url: string,
  body: object | string | Buffer,
  who: Who = "editor",
  headers: Record<string, string> = {},
) => {
  const raw = typeof body === "string" || Buffer.isBuffer(body);
  return fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      "Content-Type": raw ? "text/markdown" : "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: raw ? (body as string) : JSON.stringify(body),
  });
};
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
const create = async (body: object = {}, url = inProject(), who?: Who) => {
  const { notes, omittedNotes, ...page } = await ok(
    await send("POST", url, { title: "Plan", type: type.plan, ...body }, who),
    201,
  );
  expect([notes, omittedNotes]).toEqual([[], 0]);
  return page as Doc;
};
/** Another version. */
const retitle = async (page: Doc, title: string, who?: Who) =>
  ok(
    await send(
      "PATCH",
      pageUrl(page.id),
      { version: page.version, title },
      who,
    ),
  );
const read = async (id: string, who?: Who) => {
  const response = await get(contentUrl(id), who);
  expect(response.status).toBe(200);
  return response.text();
};
type Listing = { data: Doc[]; nextCursor: string | null };
const list = async (url: string, query = "", who?: Who) =>
  ok<Listing>(await get(`${url}?${query}`, who));
const titles = async (url: string, query = "", who?: Who) =>
  (await list(url, query, who)).data.map(({ title }) => title);
const sql = (text: string) => psql("postgres", text);
/** Everything about pages in the workspace, to show that a refusal changed nothing. */
const state = () =>
  sql(
    `SELECT ${["page", "page_version", "page_head", "page_change"]
      .map(
        (table) =>
          `(SELECT coalesce(string_agg(t::text, ';' ORDER BY t::text), '') FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );
/** Who set title and type, without the versions of the content. */
const versions = (id: string) =>
  sql(
    `SELECT number || ' ' || title || ' ' || coalesce(content, '-') || ' ' || created_by || ' ' || coalesce(created_by_token::text, '-')
       FROM app.page_version WHERE page_id = '${id}' AND reason = 'change' ORDER BY number`,
  ).split("\n");
const tokenId = (hash: string) =>
  sql(`SELECT id FROM app.api_token WHERE token_hash = '${hash}'`);

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const placeMember = (
    place: string,
    workspace: string,
    kind: string,
    n: Name,
    key: string,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)})`;
  const inBoth = (n: Name, key: string) => [
    placeMember(projects[0], ws.own, "project", n, key),
    placeMember(teamspaces[0], ws.own, "teamspace", n, key),
  ];
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-seiten-${run}@buketz.test', true, ${n === "admin" || n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ('x', 'x', '${ids.admin}', true), ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Seiten 1 ${run}'), ('${ws.other}', 'Seiten 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "reader", "guest"),
    member(ws.own, "admin", "admin"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${projects[0]}', '${ws.own}', 'A', NULL), ('${projects[1]}', '${ws.own}', 'B', NULL),
  ('${archived}', '${ws.own}', 'Z', now()), ('${foreignProject}', '${ws.other}', 'C', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${teamspaces[0]}', '${ws.own}', 'T'), ('${teamspaces[1]}', '${ws.own}', 'U');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[projects[0], projects[1], archived].map((id) =>
      placeMember(id, ws.own, "project", "manager", "project_manager"),
    ),
    ...teamspaces.map((id) =>
      placeMember(id, ws.own, "teamspace", "manager", "project_manager"),
    ),
    ...inBoth("editor", "project_editor"),
    ...inBoth("reader", "project_viewer"),
    placeMember(
      foreignProject,
      ws.other,
      "project",
      "outsider",
      "project_manager",
    ),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label.plan}', '${ws.own}', 'Plan', 1, 'blue'), ('${label.note}', '${ws.own}', 'Notizen', 2, 'gray');
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES
  ('${type.plan}', '${ws.own}', 'Plan', 2, true), ('${type.note}', '${ws.own}', 'Notizen', 3, true),
  ('${type.inactive}', '${ws.own}', 'Alt', 4, false), ('${type.foreign}', '${ws.other}', 'Fremd', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'seiten ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 'p ${run}', '${limited.hash}', 'p', '{}', '{${projects[1]}}'),
  ('${ids.manager}', 't ${run}', '${oneTeamspace.hash}', 't', '{}', '{${teamspaces[0]}}');`,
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
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || count(*) FROM app.page_version WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toBe("left 0");
});

describe("pages and versions", () => {
  it("creates a page in a project and in a teamspace and reads it", async () => {
    const content = "Text mit 'Anführung'\n\n- eins\n";
    for (const [url, place] of [
      [inProject(), { projectId: projects[0], teamspaceId: null }],
      [inTeamspace(), { projectId: null, teamspaceId: teamspaces[0] }],
    ] as const) {
      const page = await create({ title: "  Ein \n Plan ", content }, url);
      const token = tokenId(tokens.editor.hash);
      expect(page).toEqual({
        id: page.id,
        ...place,
        personalId: null,
        parentId: null,
        title: "Ein Plan",
        labels: [label.plan],
        type: type.plan,
        protection: "none",
        version: 1,
        revision: 1,
        hasChildren: false,
        updatedOn: (page.updatedAt as string).slice(0, 10),
        createdOn: (page.createdAt as string).slice(0, 10),
        createdBy: ids.editor,
        createdByToken: token,
        createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
        updatedBy: ids.editor,
        updatedByToken: token,
        updatedAt: expect.stringMatching(/^\d{4}-.*Z$/),
      });
      expect(await ok(await get(pageUrl(page.id)))).toEqual(page);
      expect(
        await ok(await get(`${pageUrl(page.id)}?fields=title,version`)),
      ).toEqual({ title: "Ein Plan", version: 1 });
      const response = await get(contentUrl(page.id), "reader");
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "text/markdown; charset=utf-8",
      );
      expect(response.headers.get("etag")).toBe('"1"');
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.text()).toBe(content);
    }
  });

  it("adds a version per change of title or labels", async () => {
    const page = await create({ content: "alt" });
    const written = await retitle(page, "Titel", "manager");
    expect(written).toMatchObject({
      version: 2,
      revision: 1,
      createdBy: ids.editor,
      updatedBy: ids.manager,
    });
    const retyped = await ok(
      await send("PATCH", pageUrl(page.id), {
        version: 2,
        type: type.note,
        title: "Neu",
      }),
    );
    expect(retyped).toMatchObject({
      ...{ version: 3, title: "Neu" },
      ...{ labels: [label.note], type: type.note },
    });
    // What is already there adds no version.
    expect(await retitle(retyped, " Neu ")).toEqual(retyped);
    expect(await read(page.id)).toBe("alt\n");
    const editor = tokenId(tokens.editor.hash);
    expect(versions(page.id)).toEqual([
      `1 Plan - ${ids.editor} ${editor}`,
      // What an agent has written or renamed takes the number after it.
      `3 Titel - ${ids.manager} ${tokenId(tokens.manager.hash)}`,
      `5 Neu - ${ids.editor} ${editor}`,
    ]);
  });

  it("does not let two changes of the same version overwrite each other", async () => {
    const page = await create();
    const answers = await Promise.all(
      ["eins", "zwei"].map((title) =>
        send("PATCH", pageUrl(page.id), { title }, "editor", {
          "If-Match": '"1"',
        }),
      ),
    );
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const won = answers[0]!.status === 200 ? "eins" : "zwei";
    const error = await refusal(
      answers.find(({ status }) => status === 409)!,
      409,
      "version_conflict",
    );
    expect(error.currentVersion).toBe(2);
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({ title: won });
    expect(versions(page.id)).toHaveLength(2);
    await refusal(
      await send("PATCH", pageUrl(page.id), { title: "ohne If-Match" }),
      400,
      "invalid_request",
    );
  });

  it("repeats with the same key without a second version", async () => {
    const page = await create();
    const headers = { "Idempotency-Key": randomUUID(), "If-Match": '"1"' };
    const again = () =>
      send("PATCH", pageUrl(page.id), { title: "a" }, "editor", headers);
    const first = await ok(await again());
    expect(await ok(await again())).toEqual(first);
    expect(versions(page.id)).toHaveLength(2);
  });

  it("refuses what is not valid, naming the field", async () => {
    const page = await create();
    const before = state();
    for (const [field, value, status, code] of [
      ["title", " ", 400, "invalid_request"],
      ["title", "x".repeat(201), 400, "invalid_request"],
      ["type", type.inactive, 400, "invalid_request"],
      ["type", type.foreign, 400, "invalid_request"],
      ["content", "a\u0000b", 400, "invalid_request"],
      ["content", "ä".repeat(500_001), 413, "too_large"],
    ] as const) {
      const responses = [
        await send("POST", inProject(), {
          title: "X",
          type: type.plan,
          [field]: value,
        }),
        field === "content"
          ? await send("PUT", contentUrl(page.id), value, "editor", {
              "If-Match": '"0"',
            })
          : await send("PATCH", pageUrl(page.id), {
              version: 1,
              [field]: value,
            }),
      ];
      for (const response of responses) {
        const error = await refusal(response, status, code);
        expect(error.field).toBe(field);
      }
    }
    // Bytes that are no UTF-8 are not replaced silently.
    await refusal(
      await send(
        "PUT",
        contentUrl(page.id),
        Buffer.from([0x61, 0xff]),
        "editor",
        { "If-Match": '"0"' },
      ),
      400,
      "invalid_request",
    );
    expect(state()).toBe(before);
  });

  it("writes in a batch, except for the content of a page that exists", async () => {
    const page = await create();
    const response = await ok<{ results: { status: number; body: Doc }[] }>(
      await send("POST", "/api/v1/batch", {
        operations: [
          {
            method: "POST",
            path: inTeamspace(),
            body: { title: "B", type: type.plan, content: "im Batch" },
          },
          {
            method: "PATCH",
            path: pageUrl(page.id),
            body: { version: 1, title: "Batch" },
          },
          {
            method: "PUT",
            path: contentUrl(page.id),
            body: { revision: 0, content: "x" },
          },
        ],
      }),
    );
    expect(response.results.map(({ status }) => status)).toEqual([
      201, 200, 400,
    ]);
    expect(await read(response.results[0]!.body.id)).toBe("im Batch\n");
  });

  it("records every version for the members of the place", async () => {
    const changes = `/api/v1/workspaces/${ws.own}/changes`;
    const start = async (who: Who) =>
      (await ok<Listing>(await get(changes, who))).nextCursor;
    const [reader, admin] = [await start("reader"), await start("admin")];
    const own = await create({ title: "Delta" });
    const shared = await create({ title: "Delta" }, inTeamspace());
    await retitle(own, "Epsilon");
    // The job that follows the content of other pages may run now.
    const since = async (cursor: string | null, who: Who) =>
      (
        await ok<Listing>(await get(`${changes}?after=${cursor}`, who))
      ).data.filter(({ id }) => [own.id, shared.id].includes(id));
    expect(await since(reader, "reader")).toEqual([
      {
        type: "page",
        id: own.id,
        projectId: projects[0],
        kind: "upsert",
        version: 1,
      },
      {
        type: "page",
        id: shared.id,
        projectId: null,
        teamspaceId: teamspaces[0],
        kind: "upsert",
        version: 1,
      },
      {
        type: "page",
        id: own.id,
        projectId: projects[0],
        kind: "upsert",
        version: 2,
      },
    ]);
    expect(await since(admin, "admin")).toEqual([]);
  });
});

describe("the tree", () => {
  it("lists one level in its order, with subpages at any depth", async () => {
    for (const url of [inProject(projects[1]), inTeamspace(teamspaces[1])]) {
      const first = await create({ title: "b" }, url, "manager");
      const second = await create(
        { title: "a", type: type.note },
        url,
        "manager",
      );
      let parent = first;
      for (const title of ["c1", "c2", "c3", "c4"]) {
        parent = await create({ title, parentId: parent.id }, url, "manager");
        expect(parent).toMatchObject({ hasChildren: false });
      }
      await create({ title: "d", parentId: first.id }, url, "manager");

      const top = await list(url, "", "manager");
      expect(top.data).toEqual([
        {
          id: first.id,
          title: "b",
          type: type.plan,
          version: 1,
          hasChildren: true,
        },
        {
          id: second.id,
          title: "a",
          type: type.note,
          version: 1,
          hasChildren: false,
        },
      ]);
      expect(await titles(url, `parent=${first.id}`, "manager")).toEqual([
        "c1",
        "d",
      ]);
      expect(await titles(url, `parent=${second.id}`, "manager")).toEqual([]);
      expect(await titles(url, `type=${type.note}`, "manager")).toEqual(["a"]);
      expect(await titles(url, `label=${label.note}`, "manager")).toEqual([
        "a",
      ]);
      expect(await titles(url, "label=none", "manager")).toEqual([]);

      const seen: unknown[] = [];
      let cursor = "";
      do {
        const part = await list(
          url,
          `limit=1${cursor && `&cursor=${cursor}`}`,
          "manager",
        );
        seen.push(...part.data);
        cursor = part.nextCursor ?? "";
      } while (cursor);
      expect(seen).toEqual(top.data);

      for (const bad of ["fields=content", "type=x", "parent=x"]) {
        await refusal(
          await get(`${url}?${bad}`, "manager"),
          400,
          "invalid_request",
        );
      }
      const toon = await get(`${url}?format=toon`, "manager");
      expect(await toon.text()).toContain(
        "data[2]{id,title,type,version,hasChildren}:",
      );
    }
  });

  it("tells the last change, when and who only with the history", async () => {
    for (const url of [inProject(), inTeamspace()]) {
      const above = await create({ content: "alt" }, url);
      const page = await create({ content: "alt", parentId: above.id }, url);
      const query = `parent=${above.id}&fields=id,lastChange`;
      const seen = async (who: Who) => (await list(url, query, who)).data;
      const written = await send("PUT", contentUrl(page.id), "neu", "manager", {
        "If-Match": `"${page.revision}"`,
      });
      expect(written.status).toBe(200);
      const at = expect.stringMatching(/^\d{4}-.*Z$/);
      const on = expect.stringMatching(/^\d{4}-\d\d-\d\d$/);
      const by = {
        type: "agent",
        tokenName: null,
        account: { id: ids.manager, name: "manager" },
      };
      expect(await seen("editor")).toEqual([
        { id: page.id, lastChange: { on, at, by } },
      ]);
      // The name of a token is only for its own account.
      expect(await seen("manager")).toMatchObject([
        { lastChange: { by: { ...by, tokenName: `seiten ${run}` } } },
      ]);
      expect(await seen("reader")).toEqual([
        { id: page.id, lastChange: { on, at: null, by: null } },
      ]);
      for (const who of ["admin", "outsider", "stranger"] as const) {
        await refusal(await get(`${url}?${query}`, who), 404, "not_found");
      }
      // Only of a list, and only when it is asked for.
      expect((await list(url)).data[0]).not.toHaveProperty("lastChange");
      await refusal(
        await get(`${pageUrl(page.id)}?fields=lastChange`),
        400,
        "invalid_request",
      );
    }
  });

  it("takes only a page of the same place as parent", async () => {
    const elsewhere = await create({}, inProject(projects[1]), "manager");
    const inOtherKind = await create({}, inTeamspace(), "manager");
    const foreign = sql(
      `WITH p AS (SELECT gen_random_uuid() AS id), t AS (SELECT id FROM app.page_type WHERE id = '${type.foreign}'),
        added AS (INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id)
          SELECT p.id, '${ws.other}', '${foreignProject}', 1, 'F', t.id FROM p, t RETURNING id, workspace_id, title, type_id)
       INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content)
         SELECT id, workspace_id, 1, title, type_id, '' FROM added RETURNING page_id`,
    );
    const before = state();
    for (const parentId of [
      elsewhere.id,
      inOtherKind.id,
      foreign,
      randomUUID(),
    ]) {
      const error = await refusal(
        await send("POST", inProject(), {
          title: "X",
          type: type.plan,
          parentId,
        }),
        400,
        "invalid_request",
      );
      expect(error.field).toBe("parentId");
      const listed = await refusal(
        await get(`${inProject()}?parent=${parentId}`),
        400,
        "invalid_request",
      );
      expect(listed.field).toBe("parent");
    }
    expect(state()).toBe(before);
  });

  it("takes no page into an archived place", async () => {
    await refusal(
      await send(
        "POST",
        inProject(archived),
        { title: "X", type: type.plan },
        "manager",
      ),
      409,
      "conflict",
    );
  });
});

describe("rights", () => {
  it("a reader reads the current version, but changes nothing", async () => {
    for (const url of [inProject(), inTeamspace()]) {
      const page = await create({ content: "Text" }, url);
      const before = state();
      expect(await ok(await get(pageUrl(page.id), "reader"))).toEqual({
        ...page,
        // Who worked when stays with those who see the history.
        createdBy: null,
        createdByToken: null,
        createdAt: null,
        updatedBy: null,
        updatedByToken: null,
        updatedAt: null,
      });
      expect(await read(page.id, "reader")).toBe("Text\n");
      for (const response of [
        await send("POST", url, { title: "X", type: type.plan }, "reader"),
        await send(
          "PATCH",
          pageUrl(page.id),
          { version: 1, title: "X" },
          "reader",
        ),
        await send("PUT", contentUrl(page.id), "X", "reader", {
          "If-Match": '"1"',
        }),
      ]) {
        await refusal(response, 403, "forbidden");
      }
      expect(state()).toBe(before);
    }
  });

  it("without the place neither it nor its pages exist", async () => {
    const own = await create();
    const shared = await create({}, inTeamspace());
    const before = state();
    for (const who of ["admin", "outsider", "stranger", limited] as const) {
      for (const [page, url] of [
        [own, inProject()],
        [shared, inTeamspace()],
      ] as const) {
        for (const response of [
          await get(url, who),
          await get(`${url}?parent=${page.id}`, who),
          await send("POST", url, { title: "X", type: type.plan }, who),
          await get(pageUrl(page.id), who),
          await send(
            "PATCH",
            pageUrl(page.id),
            { version: 1, title: "X" },
            who,
          ),
          await get(contentUrl(page.id), who),
          await send("PUT", contentUrl(page.id), "X", who, {
            "If-Match": '"1"',
          }),
        ]) {
          await refusal(response, 404, "not_found");
        }
      }
    }
    expect(state()).toBe(before);
  });

  it("a token for one teamspace reaches its pages alone", async () => {
    const inside = await create({}, inTeamspace());
    const other = await create({}, inTeamspace(teamspaces[1]), "manager");
    const own = await create();
    expect((await get(pageUrl(inside.id), oneTeamspace)).status).toBe(200);
    expect((await get(contentUrl(inside.id), oneTeamspace)).status).toBe(200);
    expect((await get(inTeamspace(), oneTeamspace)).status).toBe(200);
    for (const url of [
      inTeamspace(teamspaces[1]),
      inProject(),
      pageUrl(other.id),
      contentUrl(other.id),
      pageUrl(own.id),
      contentUrl(own.id),
    ]) {
      await refusal(await get(url, oneTeamspace), 404, "not_found");
    }
  });

  it("holds in the database as well", async () => {
    const page = await retitle(await create({ content: "Text" }), "Neu");
    const child = await create({ parentId: page.id });
    const elsewhere = await create({}, inProject(projects[1]), "manager");
    const before = state();
    const as = (n: Name, statements: string) =>
      psqlSession(
        "buketz_app",
        `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true);
${statements}
COMMIT;`,
      );
    const seen = `SELECT 'sees ' || count(*) FROM page_version WHERE page_id = '${page.id}';`;
    for (const [n, count] of [
      ["editor", 4], // two titles, each with the version of the agent
      ["reader", 0], // versions are history
      ["admin", 0],
      ["outsider", 0],
      ["stranger", 0],
    ] as const) {
      expect(as(n, seen), n).toContain(`sees ${count}`);
    }
    const id = randomUUID();
    const insert = (by: Name) =>
      `INSERT INTO page (id, workspace_id, place_id, position, title, type_id, created_by)
VALUES ('${id}', '${ws.own}', '${projects[0]}', 1, 'X', '${type.plan}', '${ids[by]}');`;
    const version = (by: Name) =>
      `INSERT INTO page_version (page_id, workspace_id, number, title, type_id, content, created_by)
VALUES ('${page.id}', '${ws.own}', 5, 'X', '${type.plan}', '', '${ids[by]}');`;
    for (const n of ["reader", "admin", "outsider", "stranger"] as const) {
      expect(as(n, insert(n)), n).toContain("row-level security");
      expect(as(n, version(n)), n).toContain("row-level security");
      as(n, "UPDATE page SET title = 'Hacked';");
    }
    // None in the name of somebody else, no page without its version.
    expect(as("editor", insert("manager"))).toContain("row-level security");
    expect(as("editor", version("manager"))).toContain("row-level security");
    expect(as("editor", insert("editor"))).toContain("foreign key");
    // The tree: no cycle, no parent in another place.
    for (const parent of [page.id, child.id]) {
      expect(
        as(
          "editor",
          `UPDATE page SET parent_id = '${parent}' WHERE id = '${page.id}';`,
        ),
      ).toContain("below itself");
    }
    expect(
      as(
        "manager",
        `UPDATE page SET parent_id = '${elsewhere.id}' WHERE id = '${page.id}';`,
      ),
    ).toContain("foreign key");
    // An archived place takes none, and a move needs the right in both places.
    expect(
      as(
        "manager",
        `UPDATE page SET place_id = '${archived}' WHERE id = '${elsewhere.id}';`,
      ),
    ).toContain("takes no page");
    expect(
      as(
        "editor",
        `UPDATE page SET place_id = '${projects[1]}' WHERE id = '${child.id}';`,
      ),
    ).toContain("row-level security");
    // Not even an editor rewrites a version.
    as(
      "editor",
      "UPDATE page_version SET content = 'Hacked'; DELETE FROM page_version; DELETE FROM page;",
    );
    expect(state()).toBe(before);
  });
});

describe("the migration of the documents", () => {
  const database = `seiten_${run}`;
  const migration = "V202612222107__seiten.sql";
  const directory = join(process.cwd(), "db/migrations");
  const versionOf = (file: string) => Number(/^V(\d+)__/.exec(file)![1]);
  const inContainer = (command: string, input?: string) =>
    compose(["exec", "-T", "db", "sh", "-c", command], { input });
  const asSuperuser = (statements: string, name = database) =>
    inContainer(
      `psql -h 127.0.0.1 -U postgres -d ${name} -v ON_ERROR_STOP=1 -tAq -f -`,
      statements,
    ).trim();
  const migrate = (file: string) =>
    inContainer(
      `PGPASSWORD="$MIGRATOR_PASSWORD" psql -h 127.0.0.1 -U buketz_migrator -d ${database} -v ON_ERROR_STOP=1 -q --single-transaction -f -`,
      readFileSync(join(directory, file), "utf8"),
    );

  afterAll(() => {
    asSuperuser(`DROP DATABASE IF EXISTS ${database};`, "postgres");
  });

  it("keeps ids, versions and actors as top pages in a stable order", () => {
    asSuperuser(
      `CREATE DATABASE ${database} OWNER buketz_migrator;`,
      "postgres",
    );
    asSuperuser("ALTER SCHEMA public OWNER TO buketz_migrator;");
    const before = readdirSync(directory)
      .filter((file) => versionOf(file) < versionOf(migration))
      .sort((a, b) => versionOf(a) - versionOf(b));
    for (const file of before) migrate(file);
    const [account, workspace, project] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const documents = [randomUUID(), randomUUID(), randomUUID()];
    asSuperuser(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ('${account}', 'a', 'seiten-${run}@buketz.test', true);
INSERT INTO app.workspace (id, name) VALUES ('${workspace}', 'W');
INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${workspace}', 'P');
BEGIN;
INSERT INTO app.document (id, workspace_id, project_id, title, type_id, version, created_by)
  SELECT d.id::uuid, '${workspace}', '${project}', d.title, t.id, 3, '${account}'
    FROM (VALUES ('${documents[0]}', 'c'), ('${documents[1]}', 'A'), ('${documents[2]}', 'b')) d (id, title),
         app.document_type t;
INSERT INTO app.document_version (document_id, workspace_id, number, title, type_id, content, created_by)
  SELECT id, workspace_id, n, title, type_id, 'v' || n, created_by FROM app.document, generate_series(1, 3) n;
COMMIT;`);
    migrate(migration);
    expect(
      asSuperuser(
        `SELECT title || ' ' || position || ' ' || coalesce(parent_id::text, 'top') || ' ' || version || ' ' || id || ' ' || place_id || ' ' || created_by
           FROM app.page ORDER BY position;`,
      ).split("\n"),
    ).toEqual(
      [
        ["A", 1, documents[1]],
        ["b", 2, documents[2]],
        ["c", 3, documents[0]],
      ].map(
        ([title, position, id]) =>
          `${title} ${position} top 3 ${id} ${project} ${account}`,
      ),
    );
    expect(
      asSuperuser(
        `SELECT page_id || ' ' || string_agg(number || content || created_by, ',' ORDER BY number)
           FROM app.page_version GROUP BY page_id ORDER BY page_id;`,
      ).split("\n"),
    ).toEqual(
      [...documents]
        .sort()
        .map((id) => `${id} 1v1${account},2v2${account},3v3${account}`),
    );
  }, 120_000);
});
