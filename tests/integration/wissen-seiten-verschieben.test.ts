import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { PAGE_MOVE_MAX_PAGES } from "@/lib/pages/rules";
import { baseUrl, psql, psqlSession } from "./stack";

// Reordering pages and moving them with their subpages to another place, through the API.
const run = randomBytes(4).toString("hex");
const names = [
  "manager", // manages every place of the workspace under test
  "editor", // edits the project, reads the teamspace
  "old", // reads the project alone
  "guest", // guest of the workspace, reads the teamspace alone
  "outsider", // manages a project of another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const oneTeamspace = createApiTokenValue(); // the manager, for the teamspace
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const bulk = randomUUID(); // a project for large amounts
const teamspace = randomUUID();
const hidden = randomUUID(); // a teamspace only the manager sees
const archived = randomUUID();
const foreign = randomUUID();
const type = randomUUID();
const userList = names.map((n) => `'${ids[n]}'`).join(",");

type Doc = { id: string; version: number; [key: string]: unknown };
type Who = Name | { token: string };
const tokenOf = (who: Who) =>
  typeof who === "string" ? tokens[who].token : who.token;
type Target = { projectId: string } | { teamspaceId: string };
const inProject = (id = project) => `/api/v1/projects/${id}/pages`;
const inTeamspace = (id = teamspace) => `/api/v1/teamspaces/${id}/pages`;
const pageUrl = (id: string) => `/api/v1/pages/${id}`;

const get = (url: string, who: Who = "manager") =>
  fetch(new URL(url, baseUrl), {
    // No keep-alive, see oberflaeche-konten.test.ts.
    headers: { Authorization: `Bearer ${tokenOf(who)}`, Connection: "close" },
  });
const send = (
  method: "POST" | "PUT",
  url: string,
  body: object,
  who: Who = "manager",
  key: string = randomUUID(),
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      Authorization: `Bearer ${tokenOf(who)}`,
      Connection: "close",
      "Content-Type": "application/json",
      "Idempotency-Key": key,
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
const create = async (title: string, parentId?: string, url = inProject()) =>
  ok(await send("POST", url, { title, type, parentId }), 201);
type Listing = { data: Doc[]; nextCursor: string | null };
const titles = async (url: string, query = "") =>
  (await ok<Listing>(await get(`${url}?limit=100&${query}`))).data.map(
    ({ title }) => title,
  );
const position = (
  page: Doc,
  parentId: string | null,
  after?: string | null,
  who?: Who,
) =>
  send(
    "PUT",
    `${pageUrl(page.id)}/position`,
    { version: page.version, parentId, after },
    who,
  );
const move = (page: Doc, target: Target, who?: Who) =>
  send(
    "PUT",
    `${pageUrl(page.id)}/place`,
    { version: page.version, ...target },
    who,
  );
const preview = (page: Doc, target: Target, who?: Who) =>
  get(`${pageUrl(page.id)}/place/preview?${new URLSearchParams(target)}`, who);
const sql = (text: string) => psql("postgres", text);
/** Hashed, the amounts are more than the output of a process may hold. */
const state = () =>
  sql(
    `SELECT ${["page", "page_version", "page_head", "page_change"]
      .map(
        (table) =>
          `(SELECT md5(coalesce(string_agg(t::text, ';' ORDER BY t::text), '')) FROM app.${table} t WHERE workspace_id = '${ws.own}')`,
      )
      .join(" || ")}`,
  );
const changes = `/api/v1/workspaces/${ws.own}/changes`;
const cursorOf = async (who: Who) =>
  (await ok<Listing>(await get(changes, who))).nextCursor;
type Change = { id: string; kind: string; [key: string]: unknown };
const since = async (cursor: string | null, who: Who) =>
  (
    await ok<{ data: Change[] }>(
      await get(`${changes}?limit=100&after=${cursor}`, who),
    )
  ).data;
/** Pages without the API, for large amounts. */
const fill = (count: number, parentId: string | null) =>
  sql(
    `WITH added AS (
       INSERT INTO app.page (id, workspace_id, place_id, parent_id, position, title, type_id, created_by)
       SELECT gen_random_uuid(), '${ws.own}', '${bulk}', ${parentId ? `'${parentId}'` : "NULL"}, 1000 + n,
              'f' || n, '${type}', '${ids.manager}' FROM generate_series(1, ${count}) n
       RETURNING id, workspace_id, title, type_id, created_by)
     INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by)
       SELECT id, workspace_id, 1, title, type_id, '', created_by FROM added`,
  );

beforeAll(() => {
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const member = (workspace: string, n: Name, key: string) =>
    `('${workspace}', '${ids[n]}', ${role(key)})`;
  const at = (
    place: string,
    kind: string,
    n: Name,
    key: string,
    workspace = ws.own,
  ) => `('${place}', '${workspace}', '${kind}', '${ids[n]}', ${role(key)})`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-verschieben-${run}@buketz.test', true, ${n === "outsider"})`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('x', 'x', '${ids.outsider}', true);
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Verschieben 1 ${run}'), ('${ws.other}', 'Verschieben 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${[
    member(ws.own, "manager", "member"),
    member(ws.own, "editor", "member"),
    member(ws.own, "old", "member"),
    member(ws.own, "guest", "guest"),
    member(ws.other, "outsider", "admin"),
  ].join(",")};
INSERT INTO app.project (id, workspace_id, name, archived_at) VALUES
  ('${project}', '${ws.own}', 'A', NULL), ('${bulk}', '${ws.own}', 'M', NULL),
  ('${archived}', '${ws.own}', 'Z', now()), ('${foreign}', '${ws.other}', 'F', NULL);
INSERT INTO app.teamspace (id, workspace_id, name) VALUES
  ('${teamspace}', '${ws.own}', 'T'), ('${hidden}', '${ws.own}', 'H');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    ...[project, bulk, archived].map((id) =>
      at(id, "project", "manager", "project_manager"),
    ),
    ...[teamspace, hidden].map((id) =>
      at(id, "teamspace", "manager", "project_manager"),
    ),
    at(project, "project", "editor", "project_editor"),
    at(teamspace, "teamspace", "editor", "project_viewer"),
    at(project, "project", "old", "project_viewer"),
    at(teamspace, "teamspace", "guest", "project_viewer"),
    at(foreign, "project", "outsider", "project_manager", ws.other),
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position, active) VALUES ('${type}', '${ws.own}', 'Plan', 2, true);
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'verschieben ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.manager}', 't ${run}', '${oneTeamspace.hash}', 't', '{}', '{${teamspace}}');`,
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
SELECT 'left ' || count(*) FROM app.page WHERE workspace_id IN ('${ws.own}', '${ws.other}');`,
  );
  expect(out).toContain("left 0");
});

describe("the position of a page", () => {
  it("reorders and reparents, and records every page concerned", async () => {
    const [a, b, c] = [await create("a"), await create("b"), await create("c")];
    const level = async () =>
      (await titles(inProject())).filter((t) =>
        ["a", "b", "c"].includes(`${t}`),
      );
    await ok(await position(c, null, null));
    expect(await level()).toEqual(["c", "a", "b"]);
    await ok(await position(c, null, a.id));
    expect(await level()).toEqual(["a", "c", "b"]);

    const cursor = await cursorOf("old");
    const moved = await ok(await position(b, a.id));
    expect(moved).toMatchObject({ parentId: a.id, version: 1 });
    expect(await titles(inProject(), `parent=${a.id}`)).toEqual(["b"]);
    expect(
      (await since(cursor, "old"))
        .map(({ id, kind }) => `${kind} ${id}`)
        .sort(),
    ).toEqual([`upsert ${a.id}`, `upsert ${b.id}`].sort());

    // Behind a sibling in a new level, and back to the end of the top.
    await ok(await position(c, a.id, null));
    expect(await titles(inProject(), `parent=${a.id}`)).toEqual(["c", "b"]);
    await ok(await position(c, null));
    expect((await level()).at(-1)).toBe("c");
  });

  it("refuses what is no target and keeps everything", async () => {
    const top = await create("top");
    const child = await create("child", top.id);
    const grandchild = await create("grandchild", child.id);
    const other = await create("x", undefined, inTeamspace());
    const before = state();
    for (const parent of [top, child, grandchild]) {
      await refusal(await position(top, parent.id), 409, "conflict");
    }
    for (const [field, response] of [
      ["parentId", await position(top, other.id)],
      ["parentId", await position(top, randomUUID())],
      ["after", await position(top, null, child.id)],
      ["after", await position(top, null, top.id)],
      ["after", await position(top, null, randomUUID())],
    ] as const) {
      expect((await refusal(response, 400, "invalid_request")).field).toBe(
        field,
      );
    }
    await refusal(
      await position({ ...child, version: 9 }, null),
      409,
      "version_conflict",
    );
    await refusal(await position(child, null, null, "old"), 403, "forbidden");
    for (const who of ["outsider", "stranger", "guest"] as const) {
      await refusal(await position(child, null, null, who), 404, "not_found");
    }
    expect(state()).toBe(before);
  });

  it("does not close a cycle with two calls at once", async () => {
    for (let round = 0; round < 3; round++) {
      const [a, b] = [await create("p"), await create("q")];
      const answers = await Promise.all([position(a, b.id), position(b, a.id)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    }
  });

  it("repeats with the same key and takes part in a batch", async () => {
    const [a, b] = [await create("k"), await create("l")];
    const url = `${pageUrl(b.id)}/position`;
    const body = { version: 1, parentId: a.id };
    const key = randomUUID();
    const first = await ok(await send("PUT", url, body, "manager", key));
    const cursor = await cursorOf("manager");
    expect(await ok(await send("PUT", url, body, "manager", key))).toEqual(
      first,
    );
    expect(await since(cursor, "manager")).toEqual([]);
    const batch = await ok<{ results: { status: number }[] }>(
      await send("POST", "/api/v1/batch", {
        operations: [
          { method: "PUT", path: url, body: { version: 1, parentId: null } },
          {
            method: "PUT",
            path: `${pageUrl(a.id)}/place`,
            body: { version: 1, teamspaceId: teamspace },
          },
        ],
      }),
    );
    expect(batch.results.map(({ status }) => status)).toEqual([200, 200]);
  });
});

describe("the move to another place", () => {
  it("previews, then takes subpages and versions along", async () => {
    const root = await create("root");
    const holder = await create("holder");
    await ok(await position(root, holder.id));
    const child = await create("child", root.id);
    const leaf = await create("leaf", child.id);
    await ok(
      await send("PUT", `${pageUrl(leaf.id)}/content`, {
        revision: 0,
        content: "zwei",
      }),
    );
    const before = state();
    const answer = await ok<{ pages: number; newReaders: Doc[] }>(
      await preview(root, { teamspaceId: teamspace }),
    );
    expect(answer.pages).toBe(3);
    // Who reads the project already is not new: manager and editor.
    expect(answer.newReaders).toEqual([
      {
        id: ids.guest,
        name: "guest",
        role: expect.any(String),
        external: true,
      },
    ]);
    expect(state()).toBe(before);

    const [old, guest] = [await cursorOf("old"), await cursorOf("guest")];
    const moved = await ok(await move(root, { teamspaceId: teamspace }));
    expect(moved).toMatchObject({
      projectId: null,
      teamspaceId: teamspace,
      parentId: null,
      version: 1,
      hasChildren: true,
    });
    expect((await titles(inTeamspace())).at(-1)).toBe("root");
    expect(await titles(inTeamspace(), `parent=${child.id}`)).toEqual(["leaf"]);
    expect(await titles(inProject(), `parent=${holder.id}`)).toEqual([]);
    expect(
      sql(
        `SELECT string_agg(number::text, ',' ORDER BY number) FROM app.page_version WHERE page_id = '${leaf.id}'`,
      ),
    ).toBe("1");
    expect(
      await (await get(`${pageUrl(leaf.id)}/content`, "guest")).text(),
    ).toBe("zwei\n");

    // Who reads the old place alone loses the pages and learns nothing about the new one.
    for (const page of [root, child, leaf]) {
      await refusal(await get(pageUrl(page.id), "old"), 404, "not_found");
      await refusal(
        await get(`${pageUrl(page.id)}/content`, "old"),
        404,
        "not_found",
      );
    }
    const told = await since(old, "old");
    expect(
      told
        .map(({ id, kind, projectId }) => `${kind} ${id} ${projectId}`)
        .sort(),
    ).toEqual(
      [
        `upsert ${holder.id} ${project}`,
        ...[root, child, leaf].map(({ id }) => `delete ${id} ${project}`),
      ].sort(),
    );
    expect(JSON.stringify(told)).not.toContain(teamspace);
    expect(
      (await since(guest, "guest"))
        .map(({ id, kind }) => `${kind} ${id}`)
        .sort(),
    ).toEqual([root, child, leaf].map(({ id }) => `upsert ${id}`).sort());
    // The history belongs to the right in the new place.
    expect(await ok(await get(pageUrl(leaf.id), "guest"))).toMatchObject({
      version: 1,
      createdBy: null,
      updatedBy: null,
    });
    expect(await ok(await get(pageUrl(leaf.id), "manager"))).toMatchObject({
      createdBy: ids.manager,
    });
  });

  it("changes nothing without the right in both places", async () => {
    const page = await create("stay");
    const elsewhere = await create("there", undefined, inTeamspace());
    const before = state();
    for (const request of [move, preview]) {
      // Edits the source, only reads the target.
      await refusal(
        await request(page, { teamspaceId: teamspace }, "editor"),
        403,
        "forbidden",
      );
      // The reverse: only reads the source.
      await refusal(
        await request(elsewhere, { projectId: project }, "editor"),
        403,
        "forbidden",
      );
      // A target that the account does not see, one of another workspace and none answer alike.
      const messages = [];
      for (const target of [
        { teamspaceId: hidden },
        { projectId: foreign },
        { projectId: randomUUID() },
        { projectId: teamspace },
      ]) {
        messages.push(
          (
            await refusal(
              await request(page, target, "editor"),
              404,
              "not_found",
            )
          ).message,
        );
      }
      expect(new Set(messages).size).toBe(1);
      await refusal(
        await request(page, { projectId: archived }),
        409,
        "conflict",
      );
      for (const who of ["outsider", "stranger", "guest"] as const) {
        await refusal(
          await request(page, { teamspaceId: teamspace }, who),
          404,
          "not_found",
        );
      }
      await refusal(
        await request(page, { teamspaceId: teamspace }, "old"),
        403,
        "forbidden",
      );
    }
    await refusal(
      await move({ ...page, version: 7 }, { teamspaceId: teamspace }),
      409,
      "version_conflict",
    );
    await refusal(
      await send("PUT", `${pageUrl(page.id)}/place`, {
        version: 1,
        projectId: project,
        teamspaceId: teamspace,
      }),
      400,
      "invalid_request",
    );
    // Its own place: nothing to do.
    await ok(await move(page, { projectId: project }));
    expect(state()).toBe(before);
  });

  it("a token for one teamspace moves neither out of it nor into another", async () => {
    const inside = await create("in", undefined, inTeamspace());
    const outside = await create("out");
    const before = state();
    for (const request of [move, preview]) {
      await refusal(
        await request(inside, { projectId: project }, oneTeamspace),
        404,
        "not_found",
      );
      await refusal(
        await request(outside, { teamspaceId: teamspace }, oneTeamspace),
        404,
        "not_found",
      );
    }
    expect(state()).toBe(before);
  });

  it("keeps a subpage created at the same time in the same place", async () => {
    for (let round = 0; round < 3; round++) {
      const root = await create("race");
      const [created, moved] = await Promise.all([
        send("POST", inProject(), { title: "new", type, parentId: root.id }),
        move(root, { teamspaceId: teamspace }),
      ]);
      expect(moved.status).toBe(200);
      expect([201, 400]).toContain(created.status);
      expect(
        sql(
          `SELECT count(*) FROM app.page WHERE (id = '${root.id}' OR parent_id = '${root.id}')
             AND place_id <> '${teamspace}'`,
        ),
      ).toBe("0");
    }
  });
});

describe("amounts", () => {
  it("lists a level of 1000 among 10000 pages and limits one move", async () => {
    const root = await create("big", undefined, inProject(bulk));
    fill(1000, root.id);
    fill(9000, null);
    sql("ANALYZE app.page, app.page_version");

    const started = performance.now();
    const first = await ok<Listing>(
      await get(`${inProject(bulk)}?parent=${root.id}&limit=100`),
    );
    expect(performance.now() - started).toBeLessThan(5000);
    expect(first.data).toHaveLength(100);

    expect(
      await ok(await preview(root, { teamspaceId: teamspace })),
    ).toMatchObject({ pages: 1001 });
    await ok(await move(root, { teamspaceId: teamspace }));
    await ok(await move(root, { projectId: bulk }));

    fill(PAGE_MOVE_MAX_PAGES - 1000, root.id);
    const before = state();
    for (const request of [move, preview]) {
      await refusal(
        await request(root, { teamspaceId: teamspace }),
        409,
        "conflict",
      );
    }
    expect(state()).toBe(before);
  });
});
