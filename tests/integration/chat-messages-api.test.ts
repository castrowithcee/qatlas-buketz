import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession } from "./stack";

// Messages over the API: only for a session, hidden ones as if they did not exist, repetitions,
// versions and cursors. What the messages do is covered in chat-messages.test.ts. Everything is
// removed with SQL.
const run = randomBytes(4).toString("hex");
const names = ["owner", "anna", "ben", "guest"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = randomUUID();

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");

type Credential = { token: string } | { cookie: string };
const bearer = (n: Name): Credential => ({ token: tokens[n].token });
const as = (n: Name): Credential => ({ cookie: cookies[n] });

async function call(
  method: string,
  path: string,
  who: Credential,
  body?: object,
  headers: Record<string, string> = {},
) {
  const response = await fetch(
    new URL(`/api/v1/workspaces/${ws}${path}`, baseUrl),
    {
      method,
      headers: {
        ...("token" in who
          ? { Authorization: `Bearer ${who.token}` }
          : { Cookie: who.cookie, Origin: new URL(baseUrl).origin }),
        ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }),
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body && JSON.stringify(body),
    },
  );
  const text = await response.text();
  return {
    status: response.status,
    text,
    body: text ? JSON.parse(text) : null,
  };
}
async function expectStatus(
  answer: ReturnType<typeof call>,
  status: number,
  code?: string,
) {
  const result = await answer;
  expect(result.status, result.text).toBe(status);
  if (code) expect(result.body.error.code).toBe(code);
  return result;
}

const CHANNELS = "/chat-channels";
/** A new channel of anna, with these people in it. */
async function channel(kind: "open" | "private", ...others: Name[]) {
  const { body } = await expectStatus(
    call("POST", CHANNELS, as("anna"), { name: "Runde", kind }),
    201,
  );
  for (const other of others) {
    await expectStatus(
      call("POST", `${CHANNELS}/${body.id}/members`, as("anna"), {
        accountId: ids[other],
      }),
      204,
    );
  }
  return `${CHANNELS}/${body.id}`;
}
const write = (at: string, n: Name, body: string, id: string = randomUUID()) =>
  call("POST", `${at}/messages`, as(n), { id, body });

beforeAll(() => {
  const secret = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  for (const n of names) {
    const signature = createHmac("sha256", secret)
      .update(sessions[n])
      .digest("base64");
    cookies[n] =
      `qatlas-one.session_token=${encodeURIComponent(`${sessions[n]}.${signature}`)}`;
  }
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatmsgapi-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ChatMessagesApi ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ws}', m.id::uuid, r.id FROM (VALUES ${names
    .map(
      (n) =>
        `('${ids[n]}', '${n === "owner" || n === "guest" ? n : "member"}')`,
    )
    .join(
      ",",
    )}) m (id, key) JOIN app.role r ON r.key = m.key AND r.workspace_id IS NULL;
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'chatmsgapi ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("links, mentions and tasks over the API", () => {
  const project = randomUUID();
  const title = `Prüfen ${run}`;
  // Not below a workspace.
  const messagesOf = (id: string, who: Credential) =>
    call("GET", `/../../tasks/${id}/chat-messages`, who);

  beforeAll(() =>
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Projekt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${project}', '${ws}', 'project', '${ids.ben}', id FROM app.role WHERE key = 'project_editor' AND workspace_id IS NULL;`),
  );

  it("make one task of a message and name it to each as they may see it", async () => {
    const at = await channel("open", "ben", "guest");
    const id = randomUUID();
    await expectStatus(
      write(
        at,
        "anna",
        `${title}, [@ben](qatlas-one:account/${ids.ben})\n\nMit [x](/workspaces/${ws}/projekte/${project}/aufgaben/${project})`,
        id,
      ),
      201,
    );
    const path = `${at}/messages/${id}/task`;
    await expectStatus(
      call("POST", path, as("anna"), { projectId: project }),
      400,
      "invalid_request",
    );
    const key = { "Idempotency-Key": randomUUID() };
    const make = (headers?: Record<string, string>) =>
      call("POST", path, as("ben"), { projectId: project }, headers);
    const made = await expectStatus(make(key), 201);
    expect(made.body).toEqual({
      id: expect.any(String),
      projectId: project,
      message: expect.objectContaining({
        id,
        version: 1,
        editedAt: null,
        mentions: [{ id: ids.ben, name: "ben" }],
        links: [
          { kind: "task", id: project, madeHere: false },
          { kind: "task", id: made.body.id, madeHere: true },
        ],
      }),
    });
    expect((await expectStatus(make(key), 201)).body).toEqual(made.body);
    const again = await expectStatus(make(), 409, "task_exists");
    expect(again.body.error.tasks).toEqual([
      { id: made.body.id, isInTrash: false },
    ]);
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.idempotency_key WHERE account_id IN (${list(Object.values(ids))}) AND response_body LIKE '%${title}%'`,
      ),
    ).toBe("0");

    const targets = `/chat-links?targets=task:${made.body.id},task:${project}`;
    const seen = await expectStatus(call("GET", targets, as("ben")), 200);
    expect(seen.body.data).toEqual([
      expect.objectContaining({
        access: true,
        title: `${title}, @ben`,
        shortId: expect.stringMatching(/^[A-Z0-9]+-1$/),
        status: expect.objectContaining({ mark: "open" }),
      }),
      { kind: "task", id: project, access: false },
    ]);
    const hidden = await expectStatus(call("GET", targets, as("anna")), 200);
    expect(hidden.body.data).toEqual([
      { kind: "task", id: made.body.id, access: false },
      { kind: "task", id: project, access: false },
    ]);
    for (const wrong of ["", "task:x", `project:${project}`]) {
      await expectStatus(
        call("GET", `/chat-links?targets=${wrong}`, as("ben")),
        400,
        "invalid_request",
      );
    }
    await expectStatus(
      call("GET", targets, bearer("ben")),
      403,
      "token_not_allowed",
    );

    const named = await expectStatus(messagesOf(made.body.id, as("ben")), 200);
    expect(named.body).toMatchObject({
      data: [{ id, channel: { name: "Runde" }, message: { id } }],
      nextCursor: null,
    });
    await expectStatus(messagesOf(made.body.id, as("anna")), 404);
    await expectStatus(
      messagesOf(made.body.id, bearer("ben")),
      403,
      "token_not_allowed",
    );
  });

  it("finds whom to mention without an address", async () => {
    const at = await channel("private", "ben");
    const { body } = await expectStatus(
      call("GET", `${at}/mentionable?name=B`, as("anna")),
      200,
    );
    expect(body).toEqual({
      data: [{ id: ids.ben, name: "ben" }],
      nextCursor: null,
    });
  });
});

describe("threads and reactions over the API", () => {
  it("replies beside the channel, and tells both how much is new", async () => {
    const at = await channel("open", "ben");
    const id = randomUUID();
    await expectStatus(write(at, "anna", "Frage", id), 201);
    const message = `${at}/messages/${id}`;
    const start = await expectStatus(
      call("GET", `${message}/replies`, as("anna")),
      200,
    );
    expect(start.body).toEqual({
      data: [],
      nextCursor: null,
      changesCursor: expect.any(String),
      hasNewer: false,
    });
    const secret = `Antwort ${run}`;
    const reply = { id: randomUUID(), body: secret };
    const first = await expectStatus(
      call("POST", `${message}/replies`, as("ben"), reply),
      201,
    );
    expect(first.body).toMatchObject({
      id: reply.id,
      threadId: id,
      position: 1,
      thread: null,
    });
    expect(first.text).not.toContain(secret);
    await expectStatus(
      call("POST", `${message}/replies`, as("ben"), reply),
      200,
    );
    const nested = `${at}/messages/${reply.id}`;
    await expectStatus(
      call("POST", `${nested}/replies`, as("anna"), {
        id: randomUUID(),
        body: "x",
      }),
      409,
      "conflict",
    );
    for (const path of ["/replies", "/thread"]) {
      await expectStatus(call("GET", nested + path, as("anna")), 404);
    }
    const since = await expectStatus(
      call(
        "GET",
        `${message}/replies/changes?after=${start.body.changesCursor}`,
        as("anna"),
      ),
      200,
    );
    expect(since.body).toEqual({
      data: [{ ...first.body, body: secret }],
      nextCursor: expect.any(String),
      hasMore: false,
    });
    // A cursor of the channel is none of the thread.
    const { body: page } = await expectStatus(
      call("GET", `${at}/messages`, as("anna")),
      200,
    );
    await expectStatus(
      call(
        "GET",
        `${message}/replies/changes?after=${page.changesCursor}`,
        as("anna"),
      ),
      410,
      "cursor_expired",
    );
    expect(page.data).toEqual([
      expect.objectContaining({
        id,
        version: 1,
        revision: 2,
        thread: {
          replies: 1,
          lastReplyAt: first.body.createdAt,
          people: [
            { id: ids.anna, name: "anna" },
            { id: ids.ben, name: "ben" },
          ],
        },
      }),
    ]);

    const threads = (n: Name, query = "") =>
      expectStatus(call("GET", `/chat-threads${query}`, as(n)), 200);
    const thread = {
      id,
      channel: {
        id: at.slice(CHANNELS.length + 1),
        name: "Runde",
        kind: "open",
        archived: false,
      },
      message: page.data[0],
      readPosition: 0,
      lastPosition: 1,
      unread: 1,
      counts: true,
    };
    expect((await threads("anna")).body).toEqual({
      data: [thread],
      nextCursor: null,
      unread: 1,
    });
    expect(
      (await expectStatus(call("GET", `${message}/thread`, as("anna")), 200))
        .body,
    ).toEqual(thread);
    const read = await expectStatus(
      call("PUT", `${message}/thread/read`, as("anna"), { position: 1 }),
      200,
    );
    expect(read.body).toEqual({
      ...{ readPosition: 1, lastPosition: 1, unread: 0 },
      counts: true,
    });
    expect((await threads("anna", "?limit=1&fields=id")).body).toEqual({
      data: [{ id }],
      nextCursor: null,
      unread: 0,
    });
    // It never counted for the channel.
    expect(
      (await expectStatus(call("GET", at, as("anna")), 200)).body,
    ).toMatchObject({ lastPosition: 1, unread: 0 });
    expect(
      psql(
        "postgres",
        `SELECT count(*) FROM app.idempotency_key k WHERE k.response_body LIKE '%${secret}%'`,
      ),
    ).toBe("0");
  });

  it("takes one emoji and lists who reacted", async () => {
    const at = await channel("open", "ben");
    const id = randomUUID();
    await expectStatus(write(at, "anna", "Fertig", id), 201);
    const path = `${at}/messages/${id}/reactions`;
    const react = (n: Name, emoji: string, reacted = true) =>
      call("PUT", path, as(n), { emoji, reacted });
    for (const [n, emoji] of [
      ["ben", "👍🏽"],
      ["anna", "👍🏽"],
      ["anna", "🇩🇪"],
    ] as const) {
      await expectStatus(react(n, emoji), 200);
    }
    const again = await expectStatus(react("anna", "🇩🇪"), 200);
    expect(again.body).toMatchObject({
      revision: 4,
      reactions: [
        {
          emoji: "👍🏽",
          count: 2,
          reacted: true,
          people: [
            { id: ids.ben, name: "ben" },
            { id: ids.anna, name: "anna" },
          ],
        },
        { emoji: "🇩🇪", count: 1, reacted: true },
      ],
    });
    for (const emoji of ["ok", "👍👍", ""]) {
      const refused = await expectStatus(react("anna", emoji), 400);
      expect(refused.body.error.field).toBe("emoji");
    }
    await expectStatus(react("owner", "👍"), 403, "forbidden");
    const list = (query: Record<string, string>) =>
      expectStatus(
        call("GET", `${path}?${new URLSearchParams(query)}`, as("owner")),
        200,
      );
    const first = await list({ limit: "2" });
    expect(first.body.data).toEqual([
      { id: ids.ben, name: "ben", emoji: "👍🏽" },
      { id: ids.anna, name: "anna", emoji: "👍🏽" },
    ]);
    expect(
      (await list({ limit: "2", cursor: first.body.nextCursor })).body,
    ).toEqual({
      data: [{ id: ids.anna, name: "anna", emoji: "🇩🇪" }],
      nextCursor: null,
    });
    expect((await list({ emoji: "🇩🇪", fields: "id" })).body.data).toEqual([
      { id: ids.anna },
    ]);
  });
});

describe("messages over the API", () => {
  it("lets two members write to each other, and each sees what is new", async () => {
    const at = await channel("open", "ben");
    const start = await expectStatus(
      call("GET", `${at}/messages`, as("ben")),
      200,
    );
    expect(start.body).toEqual({
      data: [],
      nextCursor: null,
      changesCursor: expect.any(String),
      hasNewer: false,
    });
    const id = randomUUID();
    const first = await expectStatus(write(at, "anna", "**Hallo**", id), 201);
    // Without the text, as the answer is stored under its key.
    expect(first.body).toEqual({
      id,
      position: 1,
      author: {
        type: "account",
        tokenName: null,
        account: { id: ids.anna, name: "anna" },
      },
      createdAt: expect.any(String),
      editedAt: null,
      deletedAt: null,
      version: 1,
      threadId: null,
      revision: 1,
      thread: null,
      reactions: [],
      links: [],
      mentions: [],
      mentionedAgents: [],
      files: [],
    });
    const since = (after: string, n: Name) =>
      expectStatus(
        call(
          "GET",
          `${at}/messages/changes?after=${encodeURIComponent(after)}`,
          as(n),
        ),
        200,
      );
    const seen = await since(start.body.changesCursor, "ben");
    expect(seen.body).toEqual({
      data: [{ ...first.body, body: "**Hallo**" }],
      nextCursor: expect.any(String),
      hasMore: false,
      expiredBefore: null,
    });
    await expectStatus(write(at, "ben", "Selber hallo"), 201);
    const answer = await since(seen.body.nextCursor, "anna");
    expect(answer.body.data).toEqual([
      expect.objectContaining({ body: "Selber hallo", position: 2 }),
    ]);
    expect(
      (await expectStatus(call("GET", at, as("anna")), 200)).body,
    ).toMatchObject({ unread: 1, readPosition: 0 });
    const read = await expectStatus(
      call("PUT", `${at}/read`, as("anna"), { position: 2 }),
      200,
    );
    expect(read.body).toEqual({ unread: 0, readPosition: 2, lastPosition: 2 });
    const listed = await expectStatus(
      call("GET", `${CHANNELS}?joined=true&fields=id,unread`, as("ben")),
      200,
    );
    expect(listed.body.data).toContainEqual({
      id: at.slice(CHANNELS.length + 1),
      unread: 1,
    });
  });

  it("changes and deletes against the version, and leaves no text behind", async () => {
    const at = await channel("open", "ben");
    const id = randomUUID();
    const secret = `Vertraulich ${run}`;
    await expectStatus(write(at, "ben", secret, id), 201);
    const message = `${at}/messages/${id}`;
    const change = (n: Name, body: object) =>
      call("PATCH", message, as(n), body);
    await expectStatus(change("anna", { version: 1, body: "x" }), 403);
    await expectStatus(change("ben", { body: "x" }), 400);
    const empty = await expectStatus(
      change("ben", { version: 1, body: " " }),
      400,
    );
    expect(empty.body.error.field).toBe("body");
    const changed = await expectStatus(
      change("ben", { version: 1, body: `${secret}!` }),
      200,
    );
    expect(changed.body).toMatchObject({ version: 2, position: 1 });
    expect(changed.text).not.toContain(secret);
    const conflict = await expectStatus(
      change("ben", { version: 1, body: "x" }),
      409,
      "version_conflict",
    );
    expect(conflict.body.error.currentVersion).toBe(2);
    await expectStatus(call("DELETE", message, as("anna")), 400);
    await expectStatus(
      call("DELETE", message, as("anna"), undefined, { "If-Match": "2" }),
      200,
    );
    expect(
      (await expectStatus(call("GET", message, as("ben")), 200)).body,
    ).toMatchObject({ body: null, deletedAt: expect.any(String), version: 3 });
    // The same message again, with a new key.
    const again = await expectStatus(write(at, "ben", secret, id), 200);
    expect(again.body).toMatchObject({ id, version: 3 });
    await expectStatus(write(at, "anna", "x", id), 409, "conflict");
    await expectStatus(
      change("ben", { version: 3, body: "x" }),
      409,
      "conflict",
    );
    expect(
      psql(
        "postgres",
        `SELECT (SELECT count(*) FROM app.idempotency_key k WHERE k.response_body LIKE '%${secret}%')
              + (SELECT count(*) FROM app.chat_message m WHERE m.body LIKE '%${secret}%')
              + (SELECT count(*) FROM app.job j WHERE j.payload::text LIKE '%${secret}%')`,
      ),
    ).toBe("0");
  });

  it("pages backwards and takes only cursors of the same channel and use", async () => {
    const at = await channel("open");
    const other = await channel("open");
    for (const body of ["1", "2", "3"]) {
      await expectStatus(write(at, "anna", body), 201);
    }
    const get = (path: string, query: Record<string, string>) =>
      call("GET", `${path}?${new URLSearchParams(query)}`, as("ben"));
    const first = await expectStatus(
      get(`${at}/messages`, { limit: "2", fields: "body" }),
      200,
    );
    expect(first.body.data).toEqual([{ body: "3" }, { body: "2" }]);
    const { nextCursor, changesCursor } = first.body;
    const second = await expectStatus(
      get(`${at}/messages`, { limit: "2", fields: "body", cursor: nextCursor }),
      200,
    );
    expect(second.body).toMatchObject({
      data: [{ body: "1" }],
      nextCursor: null,
    });
    for (const [path, cursor] of [
      [other, nextCursor],
      [at, changesCursor],
      [at, "x"],
    ]) {
      await expectStatus(
        get(`${path}/messages`, { cursor }),
        400,
        "invalid_request",
      );
    }
    for (const [path, after] of [
      [other, changesCursor],
      [at, nextCursor],
      [at, "x"],
    ]) {
      await expectStatus(
        get(`${path}/messages/changes`, { after }),
        410,
        "cursor_expired",
      );
    }
    const now = await expectStatus(get(`${at}/messages/changes`, {}), 200);
    expect(now.body).toMatchObject({ data: [], hasMore: false });
  });

  it("begins before a position, which finds a message and pages forwards", async () => {
    const at = await channel("open");
    for (const body of ["1", "2", "3", "4", "5"]) {
      await expectStatus(write(at, "anna", body), 201);
    }
    const get = (query: Record<string, string>) =>
      call(
        "GET",
        `${at}/messages?${new URLSearchParams({ fields: "body", limit: "2", ...query })}`,
        as("ben"),
      );
    const texts = async (query: Record<string, string>) =>
      (await expectStatus(get(query), 200)).body.data.map(
        ({ body }: { body: string }) => body,
      );
    expect(await texts({ before: "4" })).toEqual(["3", "2"]);
    // The two after the third one, and what is there behind the end.
    expect(await texts({ before: "6" })).toEqual(["5", "4"]);
    expect(await texts({ before: "8" })).toEqual(["5", "4"]);
    expect(await texts({ before: "1" })).toEqual([]);
    const { nextCursor } = (await get({ before: "4" })).body;
    expect(await texts({ cursor: nextCursor })).toEqual(["1"]);
    // Forwards those next to it.
    expect(await texts({ after: "2" })).toEqual(["4", "3"]);
    expect((await get({ after: "2" })).body.hasNewer).toBe(true);
    const last = (await get({ after: "3" })).body;
    expect(last).toMatchObject({
      data: [{ body: "5" }, { body: "4" }],
      hasNewer: false,
    });
    expect(await texts({ cursor: last.nextCursor })).toEqual(["3", "2"]);
    expect(await texts({ after: "5" })).toEqual([]);
    for (const query of [
      { before: "4", cursor: nextCursor },
      { before: "4", after: "1" },
      { before: "0" },
      { before: "x" },
    ] as Record<string, string>[]) {
      const refused = await expectStatus(get(query), 400, "invalid_request");
      expect(refused.body.error.field).toBe("before");
    }
  });

  it("finds messages for those who read them, and never for a token", async () => {
    const at = await channel("private", "ben");
    const word = `suchwort${run}`;
    const [root, reply] = [randomUUID(), randomUUID()];
    await expectStatus(write(at, "anna", `Erstes ${word}`, root), 201);
    await expectStatus(
      call("POST", `${at}/messages/${root}/replies`, as("ben"), {
        id: reply,
        body: `Zweites ${word}`,
      }),
      201,
    );
    const channelId = at.split("/").at(-1)!;
    // Not below a workspace.
    const search = async (who: Credential, query: Record<string, string>) =>
      (
        await expectStatus(
          call(
            "GET",
            `/../../search?${new URLSearchParams({ q: word, ...query })}`,
            who,
          ),
          200,
        )
      ).body;
    const first = await search(as("ben"), { kind: "message", limit: "1" });
    expect(first).toMatchObject({
      data: [
        {
          kind: "message",
          id: reply,
          title: "Runde",
          excerpt: { text: `Zweites ${word}` },
          person: { type: "account", account: { id: ids.ben } },
          message: {
            channel: { id: channelId, kind: "private" },
            threadId: root,
          },
        },
      ],
      counts: { message: { count: 2, more: false } },
    });
    const { data, nextCursor, counts } = await search(as("ben"), {
      kind: "message",
      limit: "1",
      cursor: first.nextCursor,
    });
    expect(data).toMatchObject([{ id: root, message: { threadId: null } }]);
    expect([nextCursor, counts]).toEqual([null, undefined]);
    expect((await search(as("ben"), { person: ids.anna })).data).toMatchObject([
      { id: root },
    ]);

    for (const who of [as("owner"), bearer("anna"), bearer("ben")]) {
      for (const query of [{}, { kind: "message" }, { person: ids.anna }]) {
        const answer = await search(who, query as Record<string, string>);
        expect(answer).toMatchObject({
          data: [],
          nextCursor: null,
          counts: { message: { count: 0, more: false } },
        });
      }
      // As for one that does not exist.
      expect(await search(who, { channel: channelId })).toEqual(
        await search(who, { channel: randomUUID() }),
      );
    }
  });

  it("answers for a private channel like for one that does not exist, and a token never", async () => {
    const at = await channel("private", "guest");
    const id = randomUUID();
    await expectStatus(write(at, "anna", "Geheim", id), 201);
    await expectStatus(write(at, "guest", "Auch"), 201);
    const none = `${CHANNELS}/${randomUUID()}`;
    for (const [method, path, sent] of [
      ["GET", "/messages"],
      ["GET", "/messages/changes"],
      ["GET", "/messages/changes?after=x"],
      ["POST", "/messages", { id, body: "x" }],
      ["GET", `/messages/${id}`],
      ["PATCH", `/messages/${id}`, { version: 1, body: "x" }],
      ["DELETE", `/messages/${id}`],
      ["PUT", "/read", { position: 1 }],
      ["GET", `/messages/${id}/replies`],
      ["GET", `/messages/${id}/replies/changes`],
      ["POST", `/messages/${id}/replies`, { id: randomUUID(), body: "x" }],
      ["GET", `/messages/${id}/thread`],
      ["PUT", `/messages/${id}/thread/read`, { position: 1 }],
      ["GET", `/messages/${id}/reactions`],
      ["PUT", `/messages/${id}/reactions`, { emoji: "👍", reacted: true }],
      ["POST", `/messages/${id}/task`, { projectId: randomUUID() }],
      ["GET", "/mentionable"],
    ] as [string, string, object?][]) {
      const headers = method === "DELETE" ? { "If-Match": "1" } : undefined;
      const real = await expectStatus(
        call(method, at + path, as("owner"), sent, headers),
        404,
        "not_found",
      );
      const made = await call(method, none + path, as("owner"), sent, headers);
      expect(real.text, `${method} ${path}`).toBe(made.text);
      await expectStatus(
        call(method, at + path, bearer("anna"), sent, headers),
        403,
        "token_not_allowed",
      );
    }
    await expectStatus(
      call("GET", "/chat-threads", bearer("anna")),
      403,
      "token_not_allowed",
    );
    // An id from there tells nothing but that it is taken.
    const open = await channel("open", "ben");
    const taken = await expectStatus(
      write(open, "ben", "x", id),
      409,
      "conflict",
    );
    expect(taken.body.error.field).toBe("id");
    await expectStatus(write(open, "owner", "x"), 403, "forbidden");
  });
});
