import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// The versions of pages: saved on their own, before and after an agent writes and on request, and
// only for those who may see the history. People write with a session, agents with a token.
const run = randomBytes(4).toString("hex");
const names = [
  "anna", // manages the project, the only one in the hidden project
  "ben", // edits the project
  "leaver", // edits the project until a test takes that away
  "commenter", // comments in the project
  "reader", // reads the project
  "auditor", // reads the project and its history
  "writer", // edits the project without seeing its history
  "outsider", // manages a project in another workspace
  "stranger", // account without any workspace
] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const elsewhere = createApiTokenValue(); // anna, for the hidden project
const cookies = {} as Record<Name, string>;
const ws = { own: randomUUID(), other: randomUUID() };
const project = randomUUID();
const hidden = randomUUID();
const foreign = randomUUID();
const label = randomUUID();
const otherLabel = randomUUID();
const roles = { auditor: randomUUID(), writer: randomUUID() };
const secretPage = randomUUID();
/** Pages from before there were blocks, each with two versions. */
const legacy = {
  read: randomUUID(),
  written: randomUUID(),
  restored: randomUUID(),
};
const userList = names.map((n) => `'${ids[n]}'`).join(",");

/** A person in the browser, or an agent of the account. */
type Who = Name | { agent: Name } | { token: string };
const agent = (n: Name) => ({ agent: n });
const identity = (who: Who): Record<string, string> =>
  typeof who === "string"
    ? { Cookie: cookies[who], Origin: new URL(baseUrl).origin }
    : {
        Authorization: `Bearer ${"agent" in who ? tokens[who.agent].token : who.token}`,
      };
/** How a version names them. */
const person = (n: Name) => ({
  type: "account",
  tokenName: null,
  account: { id: ids[n], name: `Name ${n}` },
});
const agentOf = (n: Name) => ({
  type: "agent",
  tokenName: `Agent ${n} ${run}`,
  account: { id: ids[n], name: `Name ${n}` },
});

type Version = {
  number: number;
  title: string;
  labels: string[];
  type: string;
  reason: string;
  name: string | null;
  format: number | null;
  revision: number | null;
  actors: unknown[];
  createdAt: string;
};
type Listing = { data: Version[]; nextCursor: string | null };
type Page = { id: string; version: number; revision: number };

const pageUrl = (id: string) => `/api/v1/pages/${id}`;
const versionsUrl = (id: string) => `${pageUrl(id)}/versions`;
const get = (url: string, who: Who = "anna") =>
  fetch(new URL(url, baseUrl), { headers: identity(who) });
const send = (
  method: "POST" | "PATCH" | "PUT",
  url: string,
  body: object | string,
  who: Who = "anna",
  headers: Record<string, string> = {},
) =>
  fetch(new URL(url, baseUrl), {
    method,
    headers: {
      ...identity(who),
      "Content-Type":
        typeof body === "string" ? "text/markdown" : "application/json",
      "Idempotency-Key": randomUUID(),
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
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
  return body.error;
}
const create = async (content: string, who?: Who) =>
  ok<Page>(
    await send(
      "POST",
      `/api/v1/projects/${project}/pages`,
      { title: "Seite", labels: [label], content },
      who,
    ),
    201,
  );
const put = (
  id: string,
  revision: number,
  content: string,
  who?: Who,
  headers: Record<string, string> = {},
) =>
  send("PUT", `${pageUrl(id)}/content`, content, who, {
    "If-Match": `"${revision}"`,
    ...headers,
  });
const save = (id: string, name: string, who?: Who, headers = {}) =>
  send("POST", versionsUrl(id), { name }, who, headers);
const rename = (id: string, version: number, change: object, who?: Who) =>
  send("PATCH", pageUrl(id), { version, ...change }, who);
type Restored = {
  revision: number;
  version: number;
  title: string;
  labels: string[];
  type: string | null;
  blocks: { id: string; type: string; change: string }[];
  merged: string[];
};
const restore = (
  id: string,
  number: number,
  revision: number,
  who?: Who,
  headers = {},
) =>
  send("POST", `${versionsUrl(id)}/${number}/restore`, {}, who, {
    "If-Match": `"${revision}"`,
    ...headers,
  });
type Row = {
  change: string;
  count?: number;
  id?: string;
  html?: string | null;
  before?: string | null;
  after?: string | null;
  blocks?: {
    id: string;
    change: string[];
    differs: string[];
    attributes: string[];
  }[];
};
type Comparison = {
  from: object;
  to: object;
  title: { change: string; text: string }[] | null;
  rows: Row[];
  omitted: number;
};
const compare = (id: string, from: number, to: number, who?: Who, more = "") =>
  get(`${versionsUrl(id)}/compare?from=${from}&to=${to}${more}`, who);
const ALL =
  "number,title,labels,type,customFields,reason,name,format,revision,actors,createdAt";
const versions = async (id: string, who?: Who) =>
  (
    await ok<Listing>(
      await get(`${versionsUrl(id)}?fields=${ALL}&limit=100`, who),
    )
  ).data;
/** Why, which revision, by whom. */
const told = async (id: string) =>
  (await versions(id)).map(({ reason, revision, actors }) => [
    reason,
    revision,
    actors,
  ]);
const contentOf = (id: string, number: number, format?: string, who?: Who) =>
  get(
    `${versionsUrl(id)}/${number}/content${format ? `?format=${format}` : ""}`,
    who,
  );
async function textOf(id: string, number: number, who?: Who) {
  const response = await contentOf(id, number, undefined, who);
  expect(response.status).toBe(200);
  return response.text();
}
/** The text of every version, the oldest first. */
const texts = async (id: string) => {
  const result: string[] = [];
  for (const { number } of await versions(id)) {
    result.push(await textOf(id, number));
  }
  return result;
};

const sql = (text: string) => psql("postgres", text);
const covered = (id: string) =>
  sql(
    `SELECT revision || ' ' || coalesce(covered_revision::text, 'none') FROM app.page_head WHERE page_id = '${id}'`,
  );
const jobOf = (id: string, job = "page_version") =>
  `type = '${job}' AND key = '${id}'`;
const waiting = (id: string, job?: string) =>
  sql(
    `SELECT count(*) FROM app.job WHERE ${jobOf(id, job)} AND status <> 'done'`,
  );
/** Lets the waiting job of the page run now. */
async function rest(id: string, job?: string) {
  sql(`UPDATE app.job SET run_at = now() WHERE ${jobOf(id, job)}`);
  expect(
    await waitFor(
      async () => waiting(id, job),
      (left) => left === "0",
      30_000,
      500,
    ),
  ).toBe("0");
}

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const sessions = names.map((n) => {
    const token = randomBytes(24).toString("hex");
    const signature = createHmac("sha256", secret)
      .update(token)
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, n: Name, key: string, workspace = ws.own) =>
    `('${place}', '${workspace}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const page = (id: string, place: string, title: string, version: number) =>
    `INSERT INTO app.page (id, workspace_id, place_id, position, title, version, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', 1, '${title}', ${version}, '${ids.anna}');`;
  const text = (id: string, number: number, title: string, content: string) =>
    `INSERT INTO app.page_version (page_id, workspace_id, number, title, content, created_by)
  VALUES ('${id}', '${ws.own}', ${number}, '${title}', '${content}', '${number === 1 ? ids.anna : ids.ben}');`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-versionen-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Versionen 1 ${run}'), ('${ws.other}', 'Versionen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["anna", "ben", "leaver", "commenter", "reader", "auditor", "writer"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
INSERT INTO app.role (id, workspace_id, key, name, level) VALUES
  ('${roles.auditor}', '${ws.own}', 'auditor_${run}', 'Pruefer', 'project'),
  ('${roles.writer}', '${ws.own}', 'writer_${run}', 'Schreiber', 'project');
INSERT INTO app.role_permission (role_id, permission) VALUES
  ('${roles.auditor}', 'project.view'), ('${roles.auditor}', 'project.history'),
  ('${roles.writer}', 'project.view'), ('${roles.writer}', 'project.edit');
INSERT INTO app.project (id, workspace_id, name) VALUES
  ('${project}', '${ws.own}', 'P'), ('${hidden}', '${ws.own}', 'H'), ('${foreign}', '${ws.other}', 'F');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES
  ${[
    at(project, "anna", "manager"),
    at(hidden, "anna", "manager"),
    at(project, "ben", "editor"),
    at(project, "leaver", "editor"),
    at(project, "commenter", "commenter"),
    at(project, "reader", "viewer"),
    at(foreign, "outsider", "manager", ws.other),
    ...(["auditor", "writer"] as const).map(
      (n) =>
        `('${project}', '${ws.own}', 'project', '${ids[n]}', '${roles[n]}')`,
    ),
  ].join(",")};
INSERT INTO app.label (id, workspace_id, name, position, color) VALUES
  ('${label}', '${ws.own}', 'Plan', 1, 'blue'), ('${otherLabel}', '${ws.own}', 'Bericht', 2, 'gray');
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'Agent ${n} ${run}', '${tokens[n].hash}', 'x')`).join(",")};
INSERT INTO app.api_token (user_id, name, token_hash, prefix, workspace_ids, project_ids) VALUES
  ('${ids.anna}', 'p ${run}', '${elsewhere.hash}', 'p', '{}', '{${hidden}}');
BEGIN;
${page(secretPage, hidden, "Geheime Seite", 1)}
${text(secretPage, 1, "Geheime Seite", "")}
${Object.values(legacy)
  .map(
    (id) => `${page(id, project, "Neu", 2)}
${text(id, 1, "Alt", "# Alt\n\nerster Text\n")}
${text(id, 2, "Neu", "# Alt\n\nzweiter Text\n")}`,
  )
  .join("\n")}
COMMIT;`,
  );
  expect(out).not.toContain("ERROR");
});

// The calls of one minute are limited per token and per account in the browser.
beforeEach(() => {
  sql(
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
       (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]))`,
  );
});

afterAll(() => {
  const out = psqlSession(
    "postgres",
    `DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${userList}) UNION SELECT unnest(ARRAY[${userList}]));
DELETE FROM app.job WHERE key IN (SELECT id::text FROM app.page WHERE workspace_id = '${ws.own}');
DELETE FROM app.workspace WHERE id IN ('${ws.own}', '${ws.other}');
DELETE FROM app.auth_user WHERE id IN (${userList});
SELECT 'left ' || (SELECT count(*) FROM app.page_version WHERE workspace_id = '${ws.own}')
  + (SELECT count(*) FROM app.page_version_actor WHERE workspace_id = '${ws.own}');`,
  );
  expect(out).toBe("left 0");
});

describe("the step of an agent", () => {
  it("is a version of its own after what a person had written", async () => {
    const page = await create("eins");
    await ok(await put(page.id, 1, "eins\n\nzwei"));
    expect(await versions(page.id)).toEqual([]);

    await ok(await put(page.id, 2, "eins\n\nzwei\n\ndrei", agent("ben")));
    expect(await told(page.id)).toEqual([
      ["before_agent", 2, [person("anna")]],
      ["agent", 3, [agentOf("ben")]],
    ]);
    expect(await texts(page.id)).toEqual([
      "eins\n\nzwei\n",
      "eins\n\nzwei\n\ndrei\n",
    ]);
    expect(covered(page.id)).toBe("3 3");
    // Nothing is left for the worker to save.
    expect(waiting(page.id)).toBe("0");

    // With nothing in between there is only the next step.
    await ok(await put(page.id, 3, "vier", agent("ben")));
    expect(await told(page.id)).toHaveLength(3);
  });

  it("is told apart from the person of the same account, title included", async () => {
    const page = await create("eins");
    await ok(await put(page.id, 1, "zwei", agent("anna")));
    await ok(
      await send("PATCH", pageUrl(page.id), { version: 1, title: "Neu" }),
    );
    await ok(await put(page.id, 2, "drei", agent("anna")));
    expect(await told(page.id)).toEqual([
      ["before_agent", 1, [person("anna")]],
      ["agent", 2, [agentOf("anna")]],
      ["before_agent", 2, [person("anna")]],
      ["agent", 3, [agentOf("anna")]],
    ]);
    expect((await versions(page.id)).map(({ title }) => title)).toEqual([
      "Seite",
      "Seite",
      "Neu",
      "Neu",
    ]);
  });

  it("follows what others changed since the revision the agent had read", async () => {
    const page = await create("eins\n\nzwei");
    await ok(await put(page.id, 1, "eins A\n\nzwei"));
    await ok(await put(page.id, 1, "eins\n\nzwei B", agent("ben")));
    expect(await told(page.id)).toEqual([
      ["before_agent", 2, [person("anna")]],
      ["agent", 3, [agentOf("ben")]],
    ]);
    expect(await texts(page.id)).toEqual([
      "eins A\n\nzwei\n",
      "eins A\n\nzwei B\n",
    ]);
  });

  it("is saved with a new page, once per key and not when it is refused", async () => {
    const page = await create("eins", agent("ben"));
    expect(await told(page.id)).toEqual([["agent", 1, [agentOf("ben")]]]);
    const headers = { "Idempotency-Key": randomUUID() };
    const again = () => put(page.id, 1, "zwei", agent("ben"), headers);
    await ok(await again());
    await ok(await again());
    await ok(await put(page.id, 2, "zwei", agent("ben")));
    await refusal(
      await put(page.id, 2, `:ref[x]{page="${secretPage}"}`, agent("ben")),
      400,
      "invalid_request",
    );
    expect(await told(page.id)).toHaveLength(2);
  });
});

describe("a new title from an agent", () => {
  const titles = async (id: string) =>
    (await versions(id)).map(({ reason, revision, title, actors }) => [
      reason,
      revision,
      title,
      actors,
    ]);

  it("is a step of its own when a version holds the content", async () => {
    const page = await create("eins");
    await ok(await save(page.id, "a"), 201);
    await ok(await rename(page.id, 1, { title: "Neu" }, agent("ben")));
    await ok(await rename(page.id, 2, { labels: [otherLabel] }, agent("ben")));
    // What a person changed in between stands on its own.
    await ok(await rename(page.id, 3, { title: "Von Anna" }));
    await ok(await rename(page.id, 4, { title: "Neuer" }, agent("ben")));
    expect(await titles(page.id)).toEqual([
      ["requested", 1, "Seite", [person("anna")]],
      ["agent", 1, "Neu", [agentOf("ben")]],
      ["agent", 1, "Neu", [agentOf("ben")]],
      ["before_agent", 1, "Von Anna", [person("anna")]],
      ["agent", 1, "Neuer", [agentOf("ben")]],
    ]);
    expect((await versions(page.id)).map((it) => it.labels)).toEqual([
      [label],
      [label],
      [otherLabel],
      [otherLabel],
      [otherLabel],
    ]);
    expect(new Set(await texts(page.id))).toEqual(new Set(["eins\n"]));
    expect(waiting(page.id)).toBe("0");

    // So it can be taken back alone.
    const before = (await versions(page.id)).at(-2)!;
    expect(
      await ok<Restored>(await restore(page.id, before.number, 1)),
    ).toMatchObject({ title: "Von Anna", revision: 1, blocks: [] });
  });

  it("is one when only the followed content holds it, also without the history", async () => {
    const page = await create("# Titel\n\neins **zwei**");
    await rest(page.id, "page_content");
    await ok(await rename(page.id, 1, { title: "Neu" }, agent("writer")));
    expect(await titles(page.id)).toEqual([
      ["before_agent", 1, "Seite", [person("anna")]],
      ["agent", 1, "Neu", [agentOf("writer")]],
    ]);
    const current = await ok(
      await get(`${pageUrl(page.id)}/content?format=json`),
    );
    for (const { number, format } of await versions(page.id)) {
      expect(format).toBe(FORMAT_VERSION);
      expect(await ok(await contentOf(page.id, number, "json"))).toEqual(
        current,
      );
    }
    expect(covered(page.id)).toBe("1 1");
    expect(waiting(page.id)).toBe("0");
  });

  it("waits for the job when nothing holds the current content", async () => {
    const page = await create("eins");
    sql(
      `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE key = '${page.id}'`,
    );
    await ok(await rename(page.id, 1, { title: "Neu" }, agent("ben")));
    expect(await versions(page.id)).toEqual([]);
    await rest(page.id);
    expect(await titles(page.id)).toEqual([
      ["automatic", 1, "Neu", [person("anna"), agentOf("ben")]],
    ]);
  });
});

describe("what people write", () => {
  it("is saved when the page rests, at the latest half an hour after the first change", async () => {
    const page = await create("eins");
    const due = () =>
      sql(
        `SELECT count(*) || ' ' || bool_and(run_at - now() BETWEEN interval '4 minutes' AND interval '5 minutes')
           || ' ' || bool_and(run_at = created_at + interval '30 minutes')
           FROM app.job WHERE ${jobOf(page.id)}`,
      );
    expect(due()).toBe("1 true false");
    sql(
      `UPDATE app.job SET run_at = now() + interval '1 minute' WHERE ${jobOf(page.id)}`,
    );
    await ok(await put(page.id, 1, "zwei", "ben"));
    expect(due()).toBe("1 true false");
    sql(
      `UPDATE app.job SET created_at = now() - interval '27 minutes' WHERE ${jobOf(page.id)}`,
    );
    await ok(await put(page.id, 2, "drei"));
    expect(due()).toBe("1 false true");
    expect(await versions(page.id)).toEqual([]);

    await rest(page.id);
    const [saved, ...more] = await versions(page.id);
    expect(more).toEqual([]);
    expect(saved).toEqual({
      number: expect.any(Number),
      title: "Seite",
      labels: [label],
      type: label,
      customFields: {},
      reason: "automatic",
      name: null,
      format: FORMAT_VERSION,
      revision: 3,
      actors: [person("anna"), person("ben")],
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(await textOf(page.id, saved!.number)).toBe("drei\n");
    expect(covered(page.id)).toBe("3 3");

    // Without a change there is no other one, and a new title is a change.
    sql(
      `INSERT INTO app.job (type, key, payload) SELECT type, key, payload FROM app.job WHERE ${jobOf(page.id)} LIMIT 1`,
    );
    await rest(page.id);
    expect(await versions(page.id)).toHaveLength(1);
    await ok(
      await send(
        "PATCH",
        pageUrl(page.id),
        { version: 1, title: "Neu" },
        "ben",
      ),
    );
    await rest(page.id);
    const [, retitled] = await versions(page.id);
    expect(retitled).toMatchObject({
      title: "Neu",
      reason: "automatic",
      revision: 3,
      actors: [person("ben")],
    });
    // The version of the page itself only counts its title and labels.
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({
      version: 2,
      revision: 3,
    });
  });

  it("is saved also when the last writer lost the right", async () => {
    const page = await create("eins", "leaver");
    sql(
      `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE ${jobOf(page.id)}`,
    );
    sql(
      `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.leaver}'`,
    );
    await rest(page.id);
    expect(covered(page.id)).toBe("1 1");
    await ok(await put(page.id, 1, "zwei"));
    await rest(page.id);
    expect(await told(page.id)).toEqual([
      ["automatic", 1, [person("leaver")]],
      ["automatic", 2, [person("anna")]],
    ]);
  });

  it("is saved under a name on request, also without a change", async () => {
    const page = await create("eins");
    const headers = { "Idempotency-Key": randomUUID() };
    const first = await ok<Version>(
      await save(page.id, "  Vor dem \n Umbau ", "anna", headers),
      201,
    );
    expect(first).toEqual({
      number: expect.any(Number),
      title: "Seite",
      labels: [label],
      type: label,
      customFields: {},
      reason: "requested",
      name: "Vor dem Umbau",
      format: FORMAT_VERSION,
      revision: 1,
      actors: [person("anna")],
      createdAt: expect.stringMatching(/^\d{4}-.*Z$/),
    });
    expect(waiting(page.id)).toBe("0");
    expect(
      await ok(
        await save(page.id, "  Vor dem \n Umbau ", "anna", headers),
        201,
      ),
    ).toEqual(first);
    const second = await ok<Version>(
      await save(page.id, "Noch einmal", agent("ben")),
      201,
    );
    expect(second).toMatchObject({ revision: 1, actors: [] });
    expect(await versions(page.id)).toEqual([first, second]);
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({
      version: 1,
      revision: 1,
    });
    for (const name of [" ", "x".repeat(201), "a\u0007b"]) {
      expect(
        (await refusal(await save(page.id, name), 400, "invalid_request"))
          .field,
      ).toBe("name");
    }
    expect(await versions(page.id)).toHaveLength(2);
  });
});

describe("reading", () => {
  it("lists in parts, in both directions and with chosen fields", async () => {
    const page = await create("eins");
    for (const name of ["a", "b", "c"])
      await ok(await save(page.id, name), 201);
    for (const [order, expected] of [
      ["asc", ["a", "b", "c"]],
      ["desc", ["c", "b", "a"]],
    ] as const) {
      const seen: (string | null)[] = [];
      let cursor = "";
      let parts = 0;
      do {
        const part = await ok<Listing>(
          await get(
            `${versionsUrl(page.id)}?limit=2&fields=name&order=${order}${cursor && `&cursor=${cursor}`}`,
          ),
        );
        for (const entry of part.data) {
          expect(Object.keys(entry)).toEqual(["name"]);
          seen.push(entry.name);
        }
        cursor = part.nextCursor ?? "";
        parts += 1;
      } while (cursor && parts < 5);
      expect(parts).toBe(2);
      expect(seen).toEqual(expected);
    }
    const { data } = await ok<Listing>(await get(versionsUrl(page.id)));
    expect(Object.keys(data[0]!)).toEqual([
      "number",
      "title",
      "reason",
      "name",
      "actors",
      "createdAt",
    ]);
  });

  it("gives the content in three formats and hides titles like the page does", async () => {
    const content = `# Titel\n\n:ref[x]{page="${secretPage}"}`;
    const page = await create(content);
    const saved = await ok<Version>(await save(page.id, "a"), 201);
    const current = await ok(
      await get(`${pageUrl(page.id)}/content?format=json`),
    );
    await ok(await put(page.id, 1, `${content}\n\nmehr`));
    expect(await ok(await contentOf(page.id, saved.number, "json"))).toEqual(
      current,
    );
    const markdown = await contentOf(page.id, saved.number);
    expect(markdown.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(await markdown.text()).toContain("[Geheime Seite]");
    const html = await contentOf(page.id, saved.number, "html", "ben");
    expect(html.headers.get("content-security-policy")).toContain("sandbox");
    expect(html.headers.get("cache-control")).toBe("no-store");
    const markup = await html.text();
    expect(markup).toContain("<h1");
    expect(markup).not.toContain("Geheime Seite");
    expect(await textOf(page.id, saved.number, "ben")).toContain(
      "Keine Berechtigung",
    );
    await refusal(
      await contentOf(page.id, saved.number, "pdf"),
      400,
      "invalid_request",
    );
    // The entry of the first title is no version, and the last number is not reached yet.
    for (const number of [1, 99]) {
      await refusal(await contentOf(page.id, number), 404, "not_found");
    }
  });

  it("keeps the versions from before there were blocks", async () => {
    const expected = [
      ["change", null, [person("anna")]],
      ["change", null, [person("ben")]],
    ];
    const old = ["# Alt\n\nerster Text\n", "# Alt\n\nzweiter Text\n"];
    expect(await told(legacy.read)).toEqual(expected);
    expect(await texts(legacy.read)).toEqual(old);
    expect(await (await contentOf(legacy.read, 1, "html")).text()).toContain(
      "erster Text",
    );
    expect(await ok(await contentOf(legacy.read, 1, "json"))).toMatchObject({
      content: [{ type: "heading" }, { type: "paragraph" }],
    });

    // The first change turns the page into blocks and leaves them as they are.
    await ok(
      await put(legacy.written, 0, "# Alt\n\ndritter Text\n", agent("ben")),
    );
    expect(await told(legacy.written)).toEqual([
      ...expected,
      ["agent", 1, [agentOf("ben")]],
    ]);
    expect(await texts(legacy.written)).toEqual([
      ...old,
      "# Alt\n\ndritter Text\n",
    ]);
  });
});

describe("comparing", () => {
  const RED = ':::style{color="red"}\nzwei\n:::';
  const blockIds = async (id: string) => {
    const { content } = await ok<{ content: { attrs: { id: string } }[] }>(
      await get(`${pageUrl(id)}/content?format=json`),
    );
    return content.map(({ attrs }) => attrs.id);
  };

  it("names what was moved, colored and retitled", async () => {
    const page = await create("eins\n\nzwei\n\ndrei");
    const [, zwei, drei] = await blockIds(page.id);
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, `eins\n\n${RED}\n\ndrei`));
    await ok(await put(page.id, 2, `drei\n\neins\n\n${RED}`));
    await ok(
      await rename(page.id, 1, { title: "Neue Seite", labels: [otherLabel] }),
    );
    const now = await ok<Version>(await save(page.id, "b"), 201);

    const response = await compare(page.id, old.number, now.number);
    expect(response.headers.get("content-type")).toBe("application/json");
    const result = await ok<Comparison>(response);
    expect(result).toMatchObject({
      from: {
        number: old.number,
        title: "Seite",
        labels: [label],
        type: label,
      },
      to: {
        ...{ number: now.number, title: "Neue Seite" },
        ...{ labels: [otherLabel], type: otherLabel },
      },
      title: [
        { change: "added", text: "Neue " },
        { change: "same", text: "Seite" },
      ],
      omitted: 0,
    });
    expect(result.rows).toEqual([
      {
        change: "moved",
        id: drei,
        type: "paragraph",
        before: null,
        after: '<p data-change="moved">drei</p>',
        blocks: [
          {
            id: drei,
            type: "paragraph",
            change: ["moved"],
            differs: [],
            attributes: [],
          },
        ],
      },
      { change: "unchanged", count: 1, html: null },
      {
        change: "changed",
        id: zwei,
        type: "paragraph",
        before: '<p data-change="changed">zwei</p>',
        after: '<p data-color="red" data-change="changed">zwei</p>',
        blocks: [
          {
            id: zwei,
            type: "paragraph",
            change: ["changed"],
            differs: ["attributes"],
            attributes: ["color"],
          },
        ],
      },
      {
        change: "moved",
        id: drei,
        type: "paragraph",
        before: '<p data-change="moved">drei</p>',
        after: null,
        blocks: [],
      },
    ]);

    const same = `&unchanged=true`;
    const full = await ok<Comparison>(
      await compare(page.id, old.number, old.number, "ben", same),
    );
    expect(full).toMatchObject({
      title: null,
      rows: [
        {
          change: "unchanged",
          count: 3,
          html: "<p>eins</p><p>zwei</p><p>drei</p>",
        },
      ],
    });
  });

  it("goes word by word and hides titles like the page does", async () => {
    const link = `:ref[x]{page="${secretPage}"}`;
    const page = await create(`Der alte Satz steht hier ${link}`);
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, `Der neue Satz steht hier ${link}`));
    const now = await ok<Version>(await save(page.id, "b"), 201);
    const shown = async (who: Who) =>
      (
        await ok<Comparison>(
          await compare(page.id, old.number, now.number, who),
        )
      ).rows;
    const [row] = await shown("anna");
    expect(row!.before).toContain("Der <del>alte</del> Satz");
    expect(row!.after).toContain("Der <ins>neue</ins> Satz");
    expect(row!.after).toContain("Geheime Seite");
    const hidden = JSON.stringify(await shown("ben"));
    expect(hidden).toContain("Keine Berechtigung");
    expect(hidden).not.toContain("Geheime Seite");
    expect(hidden).not.toContain(secretPage);
  });

  it("takes versions in Markdown, with each other and with blocks", async () => {
    const changes = async (id: string, from: number, to: number) =>
      (await ok<Comparison>(await compare(id, from, to))).rows.map(
        ({ change, count, before, after }) => count ?? [change, before, after],
      );
    const words = (from: string, to: string) => [
      1,
      [
        "changed",
        `<p data-change="changed"><del>${from}</del> Text</p>`,
        `<p data-change="changed"><ins>${to}</ins> Text</p>`,
      ],
    ];
    expect(await changes(legacy.read, 1, 2)).toEqual(
      words("erster", "zweiter"),
    );
    // The test above has written this one as blocks.
    const { number } = (await versions(legacy.written)).at(-1)!;
    expect(await changes(legacy.written, 1, number)).toEqual(
      words("erster", "dritter"),
    );
    expect(await changes(legacy.written, number, 2)).toEqual(
      words("dritter", "zweiter"),
    );
  });
});

describe("restoring", () => {
  const read = async (id: string) =>
    (await get(`${pageUrl(id)}/content`)).text();
  const last = async (id: string) => (await versions(id)).at(-1)!;

  it("takes back the step of an agent alone", async () => {
    const page = await create("eins\n\nzwei");
    await ok(await put(page.id, 1, "eins\n\nzwei\n\ndrei", agent("ben")));
    const [before] = await versions(page.id);
    const log = () =>
      sql(
        `SELECT (SELECT string_agg(md5(yjs_update), ',' ORDER BY revision) FROM app.page_change WHERE page_id = '${page.id}')
           || ' ' || (SELECT string_agg(revision::text, ',') FROM app.page_state WHERE page_id = '${page.id}')`,
      );
    const was = log();
    const headers = { "Idempotency-Key": randomUUID() };
    const answer = await ok<Restored>(
      await restore(page.id, before!.number, 2, "anna", headers),
    );
    expect(answer).toEqual({
      revision: 3,
      version: 1,
      title: "Seite",
      labels: [label],
      type: label,
      customFields: {},
      blocks: [
        { id: expect.any(String), type: "paragraph", change: "removed" },
      ],
      merged: [],
    });
    expect(await read(page.id)).toBe("eins\n\nzwei\n");
    // Every block has its ID again.
    expect(
      await ok(await get(`${pageUrl(page.id)}/content?format=json`)),
    ).toEqual(await ok(await contentOf(page.id, before!.number, "json")));
    // The state everybody is connected to goes on, with one more change.
    const [changes, states] = log().split(" ");
    const [oldChanges, oldStates] = was.split(" ");
    expect(changes!.startsWith(`${oldChanges},`)).toBe(true);
    expect(changes!.split(",")).toHaveLength(3);
    expect(states).toBe(oldStates);

    // Nothing was replaced that no version had. The same key does nothing again.
    expect(await told(page.id)).toHaveLength(2);
    expect(
      await ok(await restore(page.id, before!.number, 2, "anna", headers)),
    ).toEqual(answer);
    expect(covered(page.id)).toBe("3 2");
    await rest(page.id);
    expect((await told(page.id)).at(-1)).toEqual([
      "automatic",
      3,
      [person("anna")],
    ]);
  });

  it("brings back title and labels and saves what it replaces", async () => {
    const page = await create("eins");
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, "eins ganz neu", "ben"));
    await ok(await rename(page.id, 1, { title: "Neu", labels: [otherLabel] }));
    expect(
      await ok(await restore(page.id, old.number, 2, agent("anna"))),
    ).toMatchObject({
      revision: 3,
      version: 3,
      title: "Seite",
      labels: [label],
    });
    expect((await versions(page.id)).slice(1)).toMatchObject([
      {
        reason: "before_restore",
        revision: 2,
        title: "Neu",
        labels: [otherLabel],
        actors: [person("ben"), person("anna")],
      },
      {
        reason: "agent",
        revision: 3,
        title: "Seite",
        labels: [label],
        actors: [agentOf("anna")],
      },
    ]);
    expect(await texts(page.id)).toEqual([
      "eins\n",
      "eins ganz neu\n",
      "eins\n",
    ]);
    expect(waiting(page.id)).toBe("0");

    // What was replaced comes back the same way.
    const { number } = (await versions(page.id)).at(-2)!;
    await ok(await restore(page.id, number, 3));
    expect(await read(page.id)).toBe("eins ganz neu\n");
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({
      title: "Neu",
      labels: [otherLabel],
      version: 4,
      revision: 4,
    });
  });

  it("leaves the label of the page when the old one is not active any more", async () => {
    const page = await create("eins");
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, "zwei"));
    await ok(await rename(page.id, 1, { title: "Neu", labels: [otherLabel] }));
    const setActive = (active: boolean) =>
      sql(`UPDATE app.label SET active = ${active} WHERE id = '${label}'`);
    setActive(false);
    try {
      expect(await ok(await restore(page.id, old.number, 2))).toMatchObject({
        title: "Seite",
        labels: [otherLabel],
        revision: 3,
      });
    } finally {
      setActive(true);
    }
    expect(await read(page.id)).toBe("eins\n");
  });

  it("brings back references the actor does not see, without their title", async () => {
    const link = `:ref[x]{page="${secretPage}"}`;
    const page = await create(`Siehe ${link}`);
    const old = await ok<Version>(await save(page.id, "a"), 201);
    const { losses } = await refusal(
      await put(page.id, 1, "Siehe nichts"),
      409,
      "content_would_be_lost",
    );
    await ok(
      await send(
        "PUT",
        `${pageUrl(page.id)}/content`,
        { revision: 1, content: "Siehe nichts", allow_loss: losses },
        "anna",
      ),
    );
    const response = await restore(page.id, old.number, 2, "ben");
    expect(JSON.stringify(await ok(response))).not.toContain("Geheime");
    expect(await read(page.id)).toContain("[Geheime Seite]");
    const other = await (
      await get(`${pageUrl(page.id)}/content`, "ben")
    ).text();
    expect(other).toContain("Keine Berechtigung");
    expect(other).not.toContain("Geheime Seite");
    // Writing a new one is still refused.
    await refusal(
      await put(
        page.id,
        3,
        `${other}\n\n:ref[x]{task="${randomUUID()}"}`,
        "ben",
      ),
      400,
      "invalid_request",
    );
  });

  it("takes a version in Markdown, on a page in Markdown and on blocks", async () => {
    const id = legacy.restored;
    expect(await ok(await restore(id, 1, 0, agent("ben")))).toMatchObject({
      revision: 1,
      title: "Alt",
    });
    expect(await read(id)).toBe("# Alt\n\nerster Text\n");
    // The replaced text is a version already.
    expect(await told(id)).toEqual([
      ["change", null, [person("anna")]],
      ["change", null, [person("ben")]],
      ["agent", 1, [agentOf("ben")]],
    ]);

    await ok(await put(id, 1, "# Alt\n\nerster Text\n\nund mehr"));
    await ok(await restore(id, 2, 2));
    expect(await read(id)).toBe("# Alt\n\nzweiter Text\n");
    expect(await last(id)).toMatchObject({
      reason: "before_restore",
      revision: 2,
      title: "Alt",
      actors: [person("anna")],
    });
    expect((await texts(id)).at(-1)).toBe("# Alt\n\nerster Text\n\nund mehr\n");
  });

  it("joins with what others wrote since, or changes nothing", async () => {
    const page = await create("eins\n\nzwei\n\ndrei");
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, "eins\n\nzwei\n\ndrei\n\nvier"));
    await ok(await put(page.id, 2, "eins neu\n\nzwei\n\ndrei\n\nvier", "ben"));
    // Based on revision 2, where the first block was as in the version.
    expect(await ok(await restore(page.id, old.number, 2))).toMatchObject({
      revision: 4,
      merged: [],
    });
    expect(await read(page.id)).toBe("eins neu\n\nzwei\n\ndrei\n");
    expect(await last(page.id)).toMatchObject({
      reason: "before_restore",
      revision: 3,
    });

    await ok(await put(page.id, 4, "eins neu\n\nzwei\n\ndrei\n\nfünf"));
    await ok(
      await put(page.id, 5, "eins neu\n\nzwei\n\ndrei\n\nfünf ganz", "ben"),
    );
    const count = (await versions(page.id)).length;
    await refusal(await restore(page.id, old.number, 5), 409, "block_conflict");
    expect(await versions(page.id)).toHaveLength(count);
    expect(covered(page.id)).toBe("6 3");
  });

  it("needs the revision it is based on", async () => {
    const page = await create("eins");
    const { number } = await ok<Version>(await save(page.id, "a"), 201);
    const url = `${versionsUrl(page.id)}/${number}/restore`;
    expect(
      (await refusal(await send("POST", url, {}), 400, "invalid_request"))
        .field,
    ).toBe("revision");
    await refusal(await restore(page.id, number, 9), 400, "invalid_request");
    await refusal(
      await send("POST", url, { revision: 1 }, "anna", {
        "Idempotency-Key": "",
      }),
      400,
      "invalid_request",
    );
    // Without a difference there is no new revision.
    expect(await ok(await send("POST", url, { revision: 1 }))).toMatchObject({
      revision: 1,
      version: 1,
      blocks: [],
      merged: [],
    });

    await ok(await put(page.id, 1, "zwei"));
    sql(
      `UPDATE app.page_change SET created_at = now() - interval '25 hours' WHERE page_id = '${page.id}'`,
    );
    await refusal(await restore(page.id, number, 1), 409, "revision_expired");
  });
});

describe("the cleanup", () => {
  it("deletes changes and checkpoints that a version covers after a day", async () => {
    const page = await create("eins");
    const own = `WHERE page_id = '${page.id}'`;
    // Updates without anything in them, the next write then sets a checkpoint.
    sql(
      `UPDATE app.page_head SET revision = 499 ${own};
INSERT INTO app.page_change (page_id, workspace_id, revision, yjs_update, blocks)
  SELECT '${page.id}', '${ws.own}', n, '\\x0000'::bytea, '{}'::text[] FROM generate_series(2, 499) n`,
    );
    await ok(await put(page.id, 499, "eins zwei"));
    await ok(await put(page.id, 500, "eins zwei drei"));
    const kept = () =>
      sql(
        `SELECT (SELECT count(*) || ' ' || min(revision) FROM app.page_change ${own})
           || ' ' || (SELECT string_agg(revision::text, ',' ORDER BY revision) FROM app.page_state ${own})`,
      );
    const age = (table: string, hours: number) =>
      sql(
        `UPDATE app.${table} SET created_at = now() - interval '${hours} hours' ${own}`,
      );
    const clean = () => sql("SELECT app.delete_covered_page_history(10000)");
    const all = "501 1 0,500";

    // However old, without a version nothing goes.
    age("page_change", 48);
    age("page_state", 48);
    clean();
    expect(kept()).toBe(all);
    expect(covered(page.id)).toBe("501 none");

    // And with a version nothing goes within the day.
    const saved = await ok<Version>(await save(page.id, "a"), 201);
    age("page_change", 23);
    clean();
    expect(kept()).toBe(all);

    age("page_change", 48);
    // A change that no version covers stays, and what it builds on.
    await ok(await put(page.id, 501, "eins zwei drei vier"));
    age("page_change", 48);
    clean();
    expect(kept()).toBe("2 501 500");
    expect(await textOf(page.id, saved.number)).toBe("eins zwei drei\n");
    expect(saved.actors).toEqual([person("anna")]);
    expect(await ok(await restore(page.id, saved.number, 502))).toMatchObject({
      revision: 503,
    });
    expect((await versions(page.id)).at(-1)).toMatchObject({
      reason: "before_restore",
      revision: 502,
    });
  });
});

describe("rights", () => {
  /** Each statement in a transaction of its own, as the role of the app. */
  const as = (n: Name, ...statements: string[]) =>
    psqlSession(
      "buketz_app",
      statements
        .map(
          (statement) => `BEGIN;
SELECT set_config('buketz.acting_account', '${ids[n]}', true) \\g /dev/null
${statement}
COMMIT;`,
        )
        .join("\n"),
    );

  it("let nobody see or save versions without the one to the history", async () => {
    const page = await create("eins");
    const { number } = await ok<Version>(await save(page.id, "a"), 201);
    const calls = [
      (who: Who) => get(versionsUrl(page.id), who),
      (who: Who) => contentOf(page.id, number, undefined, who),
      (who: Who) => contentOf(page.id, number, "json", who),
      (who: Who) => save(page.id, "b", who),
      (who: Who) => compare(page.id, number, number, who),
      (who: Who) => restore(page.id, number, 1, who),
    ];
    for (const who of ["reader", "commenter"] as const) {
      expect((await get(`${pageUrl(page.id)}/content`, who)).status).toBe(200);
      for (const each of [who, agent(who)]) {
        for (const call of calls) {
          await refusal(await call(each), 403, "forbidden");
        }
      }
    }
    for (const who of [
      "outsider",
      "stranger",
      agent("outsider"),
      agent("stranger"),
      { token: elsewhere.token },
    ] as const) {
      for (const call of calls) {
        await refusal(await call(who), 404, "not_found");
      }
    }
    // A number of one page leads to nothing in another.
    await refusal(
      await contentOf(secretPage, number, "json", "ben"),
      404,
      "not_found",
    );
    expect(await versions(page.id, "ben")).toHaveLength(1);
    expect(covered(page.id)).toBe("1 1");
  });

  it("take both to restore, and a number belongs to one page", async () => {
    const page = await create("eins");
    const old = await ok<Version>(await save(page.id, "a"), 201);
    await ok(await put(page.id, 1, "zwei", "writer"));
    const { number } = await ok<Version>(await save(page.id, "b"), 201);
    for (const who of ["auditor", agent("auditor")] as const) {
      await ok(await compare(page.id, old.number, number, who));
      await refusal(
        await restore(page.id, old.number, 2, who),
        403,
        "forbidden",
      );
    }
    for (const who of ["writer", agent("writer")] as const) {
      await refusal(await compare(page.id, 1, number, who), 403, "forbidden");
      await refusal(
        await restore(page.id, old.number, 2, who),
        403,
        "forbidden",
      );
    }

    const other = await create("anders");
    const { number: own } = await ok<Version>(await save(other.id, "a"), 201);
    expect(own).toBeLessThan(number);
    for (const response of [
      await compare(other.id, own, number),
      await compare(other.id, number, own),
      await restore(other.id, number, 1),
      // The entry of the first title is no version.
      await compare(other.id, 1, own),
      await restore(other.id, 1, 1),
    ]) {
      await refusal(response, 404, "not_found");
    }
    expect(covered(page.id)).toBe("2 2");
    expect(covered(other.id)).toBe("1 1");
  });

  it("hold in the database as well", async () => {
    const page = await create("eins");
    const { number } = await ok<Version>(await save(page.id, "a"), 201);
    const own = (id: string) =>
      `SELECT concat_ws(' ', 'sees',
  (SELECT count(*) FROM page_version WHERE page_id = '${id}'),
  (SELECT count(*) FROM page_version_actor WHERE page_id = '${id}'));`;
    expect(as("ben", own(page.id))).toBe("sees 2 2");
    // A page without blocks has its content in the current entry, only that is open to readers.
    expect(as("reader", own(legacy.read))).toBe("sees 1 0");
    for (const n of ["reader", "commenter", "outsider", "stranger"] as const) {
      expect(as(n, own(page.id)), n).toBe("sees 0 0");
      expect(
        as(
          n,
          `SELECT app.save_page_version('${page.id}', 1, '{"formatVersion": 1}', 'requested', 'x');`,
        ),
        n,
      ).toContain("cannot be edited");
    }
    const before = sql(
      `SELECT string_agg(v::text, ';' ORDER BY number) FROM app.page_version v WHERE page_id = '${page.id}'`,
    );
    // Not even an editor makes one up, adds an actor or changes what is there.
    const out = as(
      "ben",
      `INSERT INTO page_version (page_id, workspace_id, number, title, reason, name, revision, format, blocks, created_by)
VALUES ('${page.id}', '${ws.own}', 9, 'X', 'requested', 'x', 1, 1, '{}', '${ids.ben}');`,
      `INSERT INTO page_version_actor (page_id, workspace_id, number, position, account_id)
VALUES ('${page.id}', '${ws.own}', ${number}, 9, '${ids.anna}');`,
      `UPDATE page_version SET title = 'X';`,
      `DELETE FROM page_version;`,
      `UPDATE page_version_actor SET account_id = '${ids.ben}';`,
      `DELETE FROM page_version_actor;`,
    );
    expect(out.match(/row-level security/g)).toHaveLength(2);
    expect(
      sql(
        `SELECT string_agg(v::text, ';' ORDER BY number) FROM app.page_version v WHERE page_id = '${page.id}'`,
      ),
    ).toBe(before);
    expect((await versions(page.id))[0]!.actors).toEqual([person("anna")]);
  });
});
