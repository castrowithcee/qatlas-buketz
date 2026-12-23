import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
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
const type = randomUUID();
const secretPage = randomUUID();
/** Pages from before there were blocks, each with two versions. */
const legacy = { read: randomUUID(), written: randomUUID() };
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
      { title: "Seite", type, content },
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
const ALL = "number,title,type,reason,name,format,revision,actors,createdAt";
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
const jobOf = (id: string) => `type = 'page_version' AND key = '${id}'`;
const waiting = (id: string) =>
  sql(`SELECT count(*) FROM app.job WHERE ${jobOf(id)} AND status <> 'done'`);
/** Lets the waiting job of the page run now. */
async function rest(id: string) {
  sql(`UPDATE app.job SET run_at = now() WHERE ${jobOf(id)}`);
  expect(
    await waitFor(
      async () => waiting(id),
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
      `buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
    return `('${randomUUID()}', now() + interval '1 hour', '${token}', now(), '${ids[n]}')`;
  });
  const role = (key: string) =>
    `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
  const at = (place: string, n: Name, key: string, workspace = ws.own) =>
    `('${place}', '${workspace}', 'project', '${ids[n]}', ${role(`project_${key}`)})`;
  const page = (id: string, place: string, title: string, version: number) =>
    `INSERT INTO app.page (id, workspace_id, place_id, position, title, type_id, version, created_by)
  VALUES ('${id}', '${ws.own}', '${place}', 1, '${title}', '${type}', ${version}, '${ids.anna}');`;
  const text = (id: string, number: number, title: string, content: string) =>
    `INSERT INTO app.page_version (page_id, workspace_id, number, title, type_id, content, created_by)
  VALUES ('${id}', '${ws.own}', ${number}, '${title}', '${type}', '${content}', '${number === 1 ? ids.anna : ids.ben}');`;
  const out = psqlSession(
    "postgres",
    `INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', 'Name ${n}', '${n}-versionen-${run}@buketz.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES ${sessions.join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws.own}', 'Versionen 1 ${run}'), ('${ws.other}', 'Versionen 2 ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES
  ${(["anna", "ben", "leaver", "commenter", "reader"] as const).map((n) => `('${ws.own}', '${ids[n]}', ${role("member")})`).join(",")},
  ('${ws.other}', '${ids.outsider}', ${role("member")});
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
  ].join(",")};
INSERT INTO app.page_type (id, workspace_id, name, position) VALUES ('${type}', '${ws.own}', 'Plan', 2);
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
      type,
      reason: "automatic",
      name: null,
      format: 1,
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
    // The version of the page itself only counts its title and type.
    expect(await ok(await get(pageUrl(page.id)))).toMatchObject({
      version: 2,
      revision: 3,
    });
  });

  it("waits for the next change when the last writer lost the right", async () => {
    const page = await create("eins", "leaver");
    sql(
      `UPDATE app.job SET run_at = now() + interval '1 hour' WHERE ${jobOf(page.id)}`,
    );
    sql(
      `DELETE FROM app.place_member WHERE place_id = '${project}' AND user_id = '${ids.leaver}'`,
    );
    await rest(page.id);
    expect(await versions(page.id)).toEqual([]);
    expect(covered(page.id)).toBe("1 none");
    await ok(await put(page.id, 1, "zwei"));
    await rest(page.id);
    expect(await told(page.id)).toEqual([
      ["automatic", 2, [person("leaver"), person("anna")]],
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
      type,
      reason: "requested",
      name: "Vor dem Umbau",
      format: 1,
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
      "nicht verfügbar",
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
      `INSERT INTO page_version (page_id, workspace_id, number, title, type_id, reason, name, revision, format, blocks, created_by)
VALUES ('${page.id}', '${ws.own}', 9, 'X', '${type}', 'requested', 'x', 1, 1, '{}', '${ids.ben}');`,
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
