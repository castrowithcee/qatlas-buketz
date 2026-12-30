import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import { createApiTokenValue } from "@/lib/tokens/token";
import { baseUrl, compose, psql, psqlSession, waitFor } from "./stack";

// Direct conversations over the API, and that no other answer about the workspace tells of one. What
// they do is covered in chat-direct.test.ts.
const run = randomBytes(4).toString("hex");
const names = ["owner", "instance", "anna", "ben", "cara"] as const;
type Name = (typeof names)[number];
const byName = <T>(make: (n: Name) => T) =>
  Object.fromEntries(names.map((n) => [n, make(n)])) as Record<Name, T>;
const ids = byName(() => randomUUID());
const tokens = byName(() => createApiTokenValue());
const sessions = byName(() => randomBytes(24).toString("hex"));
const cookies = {} as Record<Name, string>;
const ws = randomUUID();
const SECRET = `verschwiegen${run}`;

const list = (values: string[]) => values.map((v) => `'${v}'`).join(",");
const admin = (text: string) =>
  expect(psqlSession("postgres", text), text).not.toContain("ERROR");
const forgetRequests = () =>
  psql(
    "postgres",
    `DELETE FROM app.rate_limit_counter WHERE key ~ '${Object.values(ids).join("|")}'
  OR key ~ (SELECT string_agg(id::text, '|') FROM app.api_token WHERE user_id IN (${list(Object.values(ids))}))`,
  );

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
  const response = await fetch(new URL(`/api/v1${path}`, baseUrl), {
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
  });
  return { status: response.status, text: await response.text() };
}
async function ok(answer: ReturnType<typeof call>, status = 200) {
  const result = await answer;
  expect(result.status, result.text).toBe(status);
  return result.text ? JSON.parse(result.text) : null;
}

const HERE = `/workspaces/${ws}`;
const CONVERSATIONS = `${HERE}/chat-conversations`;
const say = (who: Name, channel: string, body = SECRET) =>
  ok(
    call("POST", `${HERE}/chat-channels/${channel}/messages`, as(who), {
      id: randomUUID(),
      body,
    }),
    201,
  );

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
  admin(`INSERT INTO app.auth_user (id, name, email, email_verified, two_factor_enabled) VALUES
  ${names.map((n) => `('${ids[n]}', '${n}', '${n}-directapi-${run}@qatlas-one.test', true, true)`).join(",")};
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES
  ${names.map((n) => `('x', 'x', '${ids[n]}', true)`).join(",")};
INSERT INTO app.instance_admin (user_id) VALUES ('${ids.instance}');
INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id) VALUES
  ${names.map((n) => `('${randomUUID()}', now() + interval '1 hour', '${sessions[n]}', now(), '${ids[n]}')`).join(",")};
INSERT INTO app.workspace (id, name) VALUES ('${ws}', 'DirectApi ${run}');
INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
  SELECT '${ws}', m.id::uuid, r.id FROM (VALUES ('${ids.owner}', 'owner'), ('${ids.anna}', 'member'), ('${ids.ben}', 'member'), ('${ids.cara}', 'member')) m (id, key)
    JOIN app.role r ON r.key = m.key AND r.workspace_id IS NULL;
INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES
  ${names.map((n) => `('${ids[n]}', 'directapi ${run}', '${tokens[n].hash}', '${tokens[n].displayPrefix}')`).join(",")};`);
});

afterAll(() => {
  forgetRequests();
  admin(`DELETE FROM app.workspace WHERE id = '${ws}';
DELETE FROM app.auth_user WHERE id IN (${list(Object.values(ids))});`);
});

describe("direct conversations over the API", () => {
  it("open for a session, are listed with messages and hidden until the next one", async () => {
    const mine = await ok(
      call("PUT", `${CONVERSATIONS}/${ids.ben}`, as("anna")),
    );
    expect(mine).toEqual({
      id: expect.any(String),
      name: "ben",
      kind: "direct",
      general: false,
      description: "",
      archived: false,
      place: null,
      person: { id: ids.ben, name: "ben", deleted: false },
      agent: null,
      guests: null,
      joined: true,
      canWrite: true,
      canManage: false,
      hidden: false,
      memberCount: null,
      lastPosition: 0,
      readPosition: 0,
      unread: 0,
      notify: "all",
      counts: true,
      version: 1,
      lastMessageAt: null,
    });
    expect(
      (await ok(call("PUT", `${CONVERSATIONS}/${ids.anna}`, as("ben")))).id,
    ).toBe(mine.id);
    const nothing = { data: [], nextCursor: null, unread: 0 };
    expect(await ok(call("GET", CONVERSATIONS, as("anna")))).toEqual(nothing);

    await say("ben", mine.id);
    const { lastMessageAt } = await ok(
      call("PUT", `${CONVERSATIONS}/${ids.ben}`, as("anna")),
    );
    const listed = {
      id: mine.id,
      person: { id: ids.ben, name: "ben", deleted: false },
      agent: null,
      unread: 1,
      lastMessageAt,
    };
    expect(await ok(call("GET", CONVERSATIONS, as("anna")))).toEqual({
      ...nothing,
      data: [listed],
      unread: 1,
    });
    const other = await ok(
      call("PUT", `${CONVERSATIONS}/${ids.cara}`, as("anna")),
    );
    await say("anna", other.id, "Hallo");
    const first = await ok(
      call("GET", `${CONVERSATIONS}?limit=1&fields=id`, as("anna")),
    );
    expect(first).toEqual({
      data: [{ id: other.id }],
      nextCursor: expect.any(String),
      unread: 1,
    });
    expect(
      await ok(
        call(
          "GET",
          `${CONVERSATIONS}?limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
          as("anna"),
        ),
      ),
    ).toEqual({ data: [listed], nextCursor: null, unread: 1 });

    const channel = `${HERE}/chat-channels/${mine.id}`;
    await ok(
      call("PUT", `${channel}/hidden`, as("anna"), { hidden: true }),
      204,
    );
    expect(
      (await ok(call("GET", CONVERSATIONS, as("anna")))).data,
    ).toHaveLength(1);
    await say("ben", mine.id);
    expect(
      (await ok(call("GET", CONVERSATIONS, as("anna")))).data,
    ).toHaveLength(2);
    for (const [method, path, body] of [
      ["PATCH", "", { version: 1, name: "x" }],
      ["POST", "/join"],
      ["POST", "/leave"],
      ["POST", "/members", { accountId: ids.cara }],
      ["GET", "/candidates?search=a"],
      ["DELETE", `/members/${ids.ben}`],
      ["PATCH", `/members/${ids.anna}`, { manages: true }],
    ] as [string, string, object?][]) {
      await ok(call(method, `${channel}${path}`, as("anna"), body), 409);
    }
    await ok(
      call("DELETE", channel, as("anna"), undefined, { "If-Match": "1" }),
      409,
    );
  });

  it("refuse tokens, and everybody else as if they did not exist", async () => {
    const { id } = await ok(
      call("PUT", `${CONVERSATIONS}/${ids.ben}`, as("anna")),
    );
    const message = await say("anna", id);
    for (const [method, path] of [
      ["GET", CONVERSATIONS],
      ["PUT", `${CONVERSATIONS}/${ids.ben}`],
      ["GET", `${HERE}/chat-channels/${id}`],
      ["GET", `${HERE}/chat-channels/${id}/messages`],
    ] as const) {
      const answer = await call(method, path, bearer("anna"));
      expect(answer.status, path).toBe(403);
      expect(answer.text).toContain("token_not_allowed");
    }
    const none = randomUUID();
    for (const n of ["owner", "instance", "cara"] as const) {
      for (const [method, path, body] of [
        ["GET", ""],
        ["GET", "/messages"],
        ["GET", "/messages/changes"],
        ["GET", `/messages/${message.id}`],
        ["GET", `/messages/${message.id}/replies`],
        ["GET", `/messages/${message.id}/reactions`],
        ["GET", "/members"],
        ["PUT", "/read", { position: 1 }],
        ["PUT", "/hidden", { hidden: true }],
        ["POST", "/messages", { id: message.id, body: "x" }],
        ["POST", "/join"],
      ] as [string, string, object?][]) {
        const [found, missing] = await Promise.all(
          [id, none].map((channel) =>
            call(
              method,
              `${HERE}/chat-channels/${channel}${path}`,
              as(n),
              body,
            ),
          ),
        );
        expect(found!.status, `${n} ${path}`).toBe(404);
        expect(found!.text).toBe(missing!.text);
      }
    }
    // Nobody hears why somebody cannot be written to.
    const [self, outside] = await Promise.all(
      [ids.anna, ids.instance].map((person) =>
        call("PUT", `${CONVERSATIONS}/${person}`, as("anna")),
      ),
    );
    expect(self!.status).toBe(404);
    expect(self!.text).toBe(outside!.text);
    await ok(call("GET", CONVERSATIONS, as("instance")), 404);
  });

  it("open with an agent in the same way, which is found by its name", async () => {
    // The token of each account has an agent of its own without a level for the chat.
    const name = `directapi ${run}`;
    const agentOf = (n: Name) =>
      psql(
        "postgres",
        `SELECT agent_id FROM app.api_token WHERE user_id = '${ids[n]}'`,
      );
    const id = agentOf("cara");
    const choice = { id, name, workspaceAgent: false, runningUntil: null };
    const agents = `${HERE}/chat-agents`;
    for (const query of ["", "?q=api%20dir", `?q=${run}`]) {
      expect(await ok(call("GET", `${agents}${query}`, as("cara")))).toEqual({
        data: [{ ...choice, reachable: false }],
      });
    }
    expect(await ok(call("GET", `${agents}?q=zzz`, as("cara")))).toEqual({
      data: [],
    });
    await ok(call("GET", agents, as("instance")), 404);
    await ok(call("GET", agents, bearer("cara")), 403);

    const conversation = `${agents}/${id}/conversation`;
    const mine = await ok(call("PUT", conversation, as("cara")));
    expect(mine).toMatchObject({
      ...{ kind: "agent", name, person: null, lastMessageAt: null },
      agent: { ...choice, reachable: false, deleted: false },
      canWrite: true,
    });
    await say("cara", mine.id, "Bis später");
    expect(
      (await ok(call("GET", CONVERSATIONS, as("cara")))).data,
    ).toContainEqual({
      ...{ id: mine.id, person: null, unread: 0 },
      agent: mine.agent,
      lastMessageAt: expect.any(String),
    });
    // Nobody hears that it is somebody else's.
    const [foreign, none] = await Promise.all(
      [id, randomUUID()].map((agent) =>
        call("PUT", `${agents}/${agent}/conversation`, as("anna")),
      ),
    );
    expect(foreign!.status).toBe(404);
    expect(foreign!.text).toBe(none!.text);

    const mentionable = `${HERE}/chat-channels/${mine.id}/mentionable-agents`;
    expect(await ok(call("GET", mentionable, as("cara")))).toEqual({
      data: [],
    });
    const setLevel = (level: string) =>
      admin(`BEGIN;
SELECT set_config('buketz.acting_account', '${ids.cara}', true);
UPDATE app.api_token SET chat_level = '${level}' WHERE agent_id = '${id}';
COMMIT;`);
    setLevel("read");
    expect(await ok(call("GET", mentionable, as("cara")))).toEqual({
      data: [choice],
    });
    await ok(call("GET", mentionable, as("anna")), 404);
    setLevel("none");
  });

  it("are found in the search by the person, for a session alone", async () => {
    const find = async (n: Name, q: string, who = as(n), only = true) => {
      const { people } = await ok(
        call(
          "GET",
          `/search?q=${q}&people=true&writableOnly=${only}&limit=5`,
          who,
        ),
      );
      const { data, count } = people as {
        data: { id: string }[];
        count: { count: number };
      };
      return [count.count, ...data.map(({ id }) => id)];
    };
    expect(await find("anna", "ben")).toEqual([1, ids.ben]);
    // By letters of the name in their order, as nothing else is found.
    expect(await find("anna", "bn")).toEqual([1, ids.ben]);
    expect(await find("anna", "anna")).toEqual([0]);
    expect(await find("anna", "ben", bearer("anna"))).toEqual([0]);
    expect(await find("anna", "ben", bearer("anna"), false)).toEqual([
      1,
      ids.ben,
    ]);
    expect(await find("instance", "ben")).toEqual([0]);
  });

  it("appear in no other answer about the workspace or the instance", async () => {
    const { id } = await ok(
      call("PUT", `${CONVERSATIONS}/${ids.ben}`, as("anna")),
    );
    const { id: message } = await say("anna", id);
    await say("ben", id);
    const reads = endpoints.filter(
      ({ method, path }) =>
        method === "GET" &&
        !path.endsWith("/stream") &&
        path.replace("{workspaceId}", "").indexOf("{") < 0,
    );
    expect(reads.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        "/api/v1/workspaces/{workspaceId}/export",
        "/api/v1/workspaces/{workspaceId}/changes",
        "/api/v1/workspaces/{workspaceId}/usage",
        "/api/v1/search",
      ]),
    );
    let answered = 0;
    for (const [n, who] of [
      ["owner", as("owner")],
      ["token of the owner", bearer("owner")],
      ["instance", as("instance")],
      ["cara", as("cara")],
      ["token of anna", bearer("anna")],
    ] as const) {
      forgetRequests();
      for (const { path } of reads) {
        const address = path
          .replace("/api/v1", "")
          .replace("{workspaceId}", ws);
        for (const query of ["", `?q=${SECRET}`, `?q=${SECRET}&limit=100`]) {
          if (query && path !== "/api/v1/search") continue;
          // Again while other exports of the stack take the places.
          const { status, text } = await waitFor(
            () => call("GET", address + query, who),
            (answer) => answer.status !== 429 && answer.status !== 503,
            60_000,
            500,
          );
          expect(status, `${n} ${address}`).toBeLessThan(500);
          if (status === 200) answered++;
          for (const told of [id, message, SECRET]) {
            // The search says what it was asked for.
            const said = query ? text.replaceAll(query.slice(3), "") : text;
            expect(said, `${n} ${address}`).not.toContain(told);
          }
        }
      }
    }
    expect(answered).toBeGreaterThan(40);
  }, 240_000);
});
