import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psqlSession } from "./stack";

// Channels over the API: only for a session, hidden ones as if they did not exist, idempotency,
// versions and pages. What the channels do is covered in chat-channels.test.ts. Everything is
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
const TRASH = "/trash/chat-channels";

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
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-chatapi-${run}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'ChatApi ${run}');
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
  ${names.map((n) => `('${ids[n]}', 'chatapi ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() => {
  const accounts = list(Object.values(ids));
  admin(`DELETE FROM app.auth_rate_limit WHERE key LIKE '%|/api/v1' AND split_part(key, '|', 1) IN
  (SELECT id::text FROM app.api_token WHERE user_id IN (${accounts}) UNION SELECT unnest(ARRAY[${accounts}]));
DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${accounts});`);
});

describe("channels over the API", () => {
  it("creates once per key, changes against the version and goes through the trash", async () => {
    const headers = { "Idempotency-Key": randomUUID() };
    const create = () =>
      call(
        "POST",
        CHANNELS,
        as("anna"),
        { name: " Technik  Runde ", kind: "open" },
        headers,
      );
    const first = await expectStatus(create(), 201);
    expect((await expectStatus(create(), 201)).body).toEqual(first.body);
    expect(first.body).toEqual({
      id: expect.any(String),
      name: "Technik Runde",
      kind: "open",
      general: false,
      description: "",
      archived: false,
      place: null,
      person: null,
      agent: null,
      guests: null,
      joined: true,
      canWrite: true,
      canManage: true,
      hidden: false,
      memberCount: 1,
      lastPosition: 0,
      readPosition: 0,
      unread: 0,
      notify: "mentions",
      counts: true,
      version: 1,
    });
    const channel = `${CHANNELS}/${first.body.id}`;
    const change = (body: object, n: Name = "anna") =>
      call("PATCH", channel, as(n), body);
    await expectStatus(change({ version: 1, kind: "private" }), 400);
    await expectStatus(change({ version: 1 }), 400);
    await expectStatus(change({ version: 1, name: " " }), 400);
    await expectStatus(change({ version: 1, name: "x" }, "ben"), 403);
    const changed = await expectStatus(
      change({ version: 1, archived: true }),
      200,
    );
    expect(changed.body).toMatchObject({ archived: true, version: 2 });
    const conflict = await expectStatus(
      change({ version: 1, archived: false }),
      409,
      "version_conflict",
    );
    expect(conflict.body.error.currentVersion).toBe(2);
    await expectStatus(
      call("POST", `${channel}/join`, as("ben")),
      409,
      "conflict",
    );
    await expectStatus(change({ version: 2, archived: false }), 200);

    await expectStatus(call("DELETE", channel, as("anna")), 400);
    await expectStatus(
      call("DELETE", channel, as("anna"), undefined, { "If-Match": "3" }),
      204,
    );
    await expectStatus(call("GET", channel, as("anna")), 404);
    expect((await call("GET", TRASH, as("ben"))).body.data).toEqual([]);
    // Of an open one also whoever may manage the settings.
    for (const n of ["anna", "owner"] as const) {
      const { body } = await expectStatus(call("GET", TRASH, as(n)), 200);
      expect(body.data, n).toEqual([
        expect.objectContaining({ id: first.body.id, version: 4 }),
      ]);
    }
    const back = await expectStatus(
      call("POST", `${channel}/restore`, as("owner"), { version: 4 }),
      200,
    );
    expect(back.body).toMatchObject({ version: 5, joined: false });
  });

  it("manages who is in it", async () => {
    const { body } = await expectStatus(
      call("POST", CHANNELS, as("anna"), { name: "Leute", kind: "private" }),
      201,
    );
    const members = `${CHANNELS}/${body.id}/members`;
    const invite = (n: Name, accountId: string) =>
      call("POST", members, as(n), { accountId });
    await expectStatus(invite("anna", ids.guest), 204);
    await expectStatus(invite("anna", ids.guest), 409, "conflict");
    await expectStatus(invite("anna", randomUUID()), 400, "invalid_request");
    await expectStatus(invite("guest", ids.ben), 403, "forbidden");
    // For an owner there is nothing.
    for (const [method, path, sent] of [
      ["GET", `${CHANNELS}/${body.id}`],
      ["GET", members],
      ["POST", members, { accountId: ids.owner }],
      ["POST", `${CHANNELS}/${body.id}/join`],
      ["POST", `${CHANNELS}/${body.id}/leave`],
      ["PATCH", `${CHANNELS}/${body.id}`, { version: 1, name: "x" }],
      ["PATCH", `${members}/${ids.anna}`, { manages: false }],
      ["DELETE", `${members}/${ids.anna}`],
    ] as [string, string, object?][]) {
      const real = await expectStatus(
        call(method, path, as("owner"), sent),
        404,
        "not_found",
      );
      const none = await call(
        method,
        path.replace(body.id, randomUUID()),
        as("owner"),
        sent,
      );
      expect(real.text, `${method} ${path}`).toBe(none.text);
    }

    const page = await expectStatus(
      call("GET", `${members}?limit=1`, as("guest")),
      200,
    );
    expect(page.body.data).toEqual([
      { id: ids.anna, name: "anna", external: false, manages: true },
    ]);
    const rest = await expectStatus(
      call(
        "GET",
        `${members}?limit=1&cursor=${encodeURIComponent(page.body.nextCursor)}`,
        as("guest"),
      ),
      200,
    );
    expect(rest.body).toEqual({
      data: [{ id: ids.guest, name: "guest", external: true, manages: false }],
      nextCursor: null,
    });

    await expectStatus(
      call("PATCH", `${members}/${ids.anna}`, as("anna"), { manages: false }),
      409,
      "conflict",
    );
    await expectStatus(
      call("PATCH", `${members}/${ids.guest}`, as("anna"), { manages: true }),
      204,
    );
    await expectStatus(
      call("DELETE", `${members}/${ids.anna}`, as("guest")),
      204,
    );
    await expectStatus(call("GET", members, as("anna")), 404);
    await expectStatus(
      call("POST", `${CHANNELS}/${body.id}/leave`, as("guest")),
      204,
    );
    const { body: left } = await expectStatus(
      call("GET", TRASH, as("guest")),
      200,
    );
    expect(left.data.map(({ id }: { id: string }) => id)).toEqual([body.id]);
  });

  it("finds whom to invite, never for a guest", async () => {
    const made = await expectStatus(
      call("POST", CHANNELS, as("anna"), { name: "Suche", kind: "private" }),
      201,
    );
    const channel = `${CHANNELS}/${made.body.id}`;
    const candidates = `${channel}/candidates?search=`;
    // Those in it are left out, guests of the workspace are found.
    expect(
      (await expectStatus(call("GET", `${candidates}ANNA`, as("anna")), 200))
        .body.data,
    ).toEqual([]);
    expect(
      (await expectStatus(call("GET", `${candidates}gue`, as("anna")), 200))
        .body.data,
    ).toEqual([{ id: ids.guest, name: "guest", external: true }]);
    await expectStatus(call("GET", `${candidates}a`, as("ben")), 404);
    await expectStatus(
      call("POST", `${channel}/members`, as("anna"), { accountId: ids.guest }),
      204,
    );
    await expectStatus(
      call("PATCH", `${channel}/members/${ids.guest}`, as("anna"), {
        manages: true,
      }),
      204,
    );
    await expectStatus(call("GET", `${candidates}a`, as("guest")), 403);
    await expectStatus(call("GET", candidates, as("anna")), 400);
    // Otherwise the guest has a channel in the tests that follow.
    await expectStatus(
      call("DELETE", `${channel}/members/${ids.guest}`, as("anna")),
      204,
    );
  });

  it("takes no token, whatever its account may do", async () => {
    const { body } = await expectStatus(
      call("POST", CHANNELS, as("anna"), { name: "Offen", kind: "open" }),
      201,
    );
    const channel = `${CHANNELS}/${body.id}`;
    for (const [method, path, sent] of [
      ["GET", CHANNELS],
      ["POST", CHANNELS, { name: "x", kind: "open" }],
      ["GET", channel],
      ["PATCH", channel, { version: 1, name: "x" }],
      ["DELETE", channel],
      ["POST", `${channel}/restore`, { version: 1 }],
      ["GET", TRASH],
      ["POST", `${channel}/join`],
      ["POST", `${channel}/leave`],
      ["GET", `${channel}/members`],
      ["POST", `${channel}/members`, { accountId: ids.ben }],
      ["PATCH", `${channel}/members/${ids.anna}`, { manages: true }],
      ["DELETE", `${channel}/members/${ids.anna}`],
      ["GET", `${channel}/candidates?search=a`],
    ] as [string, string, object?][]) {
      const answer = await expectStatus(
        call(method, path, bearer("anna"), sent),
        403,
        "token_not_allowed",
      );
      // The same for one that does not exist.
      const none = await call(
        method,
        path.replace(body.id, randomUUID()),
        bearer("anna"),
        sent,
      );
      expect(answer.text).toBe(none.text);
    }
  });

  it("lists by name, with a cursor and filters", async () => {
    const all = await expectStatus(
      call("GET", `${CHANNELS}?limit=100&fields=name`, as("ben")),
      200,
    );
    const found = all.body.data.map(({ name }: { name: string }) => name);
    expect(found).toContain("allgemein");
    expect(found).not.toContain("Leute");
    const first = await expectStatus(
      call("GET", `${CHANNELS}?limit=1&fields=name`, as("ben")),
      200,
    );
    const second = await expectStatus(
      call(
        "GET",
        `${CHANNELS}?limit=1&fields=name&cursor=${encodeURIComponent(first.body.nextCursor)}`,
        as("ben"),
      ),
      200,
    );
    expect([first, second].map(({ body }) => body.data[0].name)).toEqual(
      found.slice(0, 2),
    );
    const joined = await expectStatus(
      call("GET", `${CHANNELS}?joined=true&archive=active`, as("ben")),
      200,
    );
    expect(joined.body.data).toEqual([
      {
        id: expect.any(String),
        name: "allgemein",
        kind: "open",
        joined: true,
      },
    ]);
    await expectStatus(call("GET", `${CHANNELS}?joined=x`, as("ben")), 400);
    expect((await call("GET", CHANNELS, as("guest"))).body.data).toEqual([]);
  });

  it("switches that of a project on and off, and hides it", async () => {
    const project = randomUUID();
    admin(`INSERT INTO app.project (id, workspace_id, name) VALUES ('${project}', '${ws}', 'Umzug');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  SELECT '${project}', '${ws}', 'project', m.id::uuid, r.id
    FROM (VALUES ('${ids.anna}', 'project_manager'), ('${ids.guest}', 'project_viewer')) m (id, key)
    JOIN app.role r ON r.key = m.key AND r.workspace_id IS NULL;`);
    /** Its address is not one below the workspace. */
    const chat = (
      method: string,
      who: Credential,
      body?: object,
      kind = "projects",
    ) => call(method, `/../../${kind}/${project}/chat-channel`, who, body);
    const off = { channel: null, switchedOff: null };
    expect((await expectStatus(chat("GET", as("anna")), 200)).body).toEqual({
      ...off,
      canSwitch: true,
    });
    for (const who of [bearer("anna"), bearer("ben")]) {
      for (const [method, body] of [["GET"], ["PUT", { enabled: true }]] as [
        string,
        object?,
      ][]) {
        await expectStatus(chat(method, who, body), 403, "token_not_allowed");
      }
    }
    await expectStatus(chat("GET", as("ben")), 404);
    await expectStatus(chat("GET", as("anna"), undefined, "teamspaces"), 404);
    await expectStatus(chat("PUT", as("ben"), { enabled: true }), 404);
    await expectStatus(chat("PUT", as("guest"), { enabled: true }), 403);
    await expectStatus(chat("PUT", as("anna"), {}), 400);
    const { body } = await expectStatus(
      chat("PUT", as("anna"), { enabled: true }),
      200,
    );
    expect(body).toMatchObject({
      channel: {
        name: "Umzug",
        kind: "place",
        place: { id: project, kind: "project", name: "Umzug" },
        guests: true,
      },
      canSwitch: true,
    });
    const channel = `${CHANNELS}/${body.channel.id}`;
    const say = (n: Name) =>
      call("POST", `${channel}/messages`, as(n), {
        id: randomUUID(),
        body: "Hallo",
      });
    const listed = async (query: string) =>
      (await call("GET", `${CHANNELS}?${query}`, as("guest"))).body.data.map(
        ({ id }: { id: string }) => id,
      );
    expect(await listed("limit=100")).toEqual([]);
    await expectStatus(say("anna"), 201);
    await expectStatus(say("guest"), 403);
    expect(await listed("limit=100")).toEqual([body.channel.id]);
    const hide = (at: string, hidden: unknown) =>
      call("PUT", `${at}/hidden`, as("guest"), { hidden });
    await expectStatus(hide(channel, "x"), 400);
    await expectStatus(hide(channel, true), 204);
    expect(await listed("limit=100")).toEqual([]);
    expect(await listed("hidden=true")).toEqual([body.channel.id]);
    await expectStatus(hide(`${CHANNELS}/${randomUUID()}`, true), 404);
    await expectStatus(call("POST", `${channel}/join`, as("guest")), 409);
    await expectStatus(
      call("DELETE", channel, as("anna"), undefined, { "If-Match": "1" }),
      409,
    );
    await expectStatus(chat("PUT", as("anna"), { enabled: false }), 200);
    await expectStatus(call("GET", channel, as("anna")), 404);
    expect((await chat("GET", as("guest"))).body).toEqual({
      ...off,
      canSwitch: false,
    });
  });
});
