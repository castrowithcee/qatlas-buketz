import { createHmac, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount, lockAccount } from "@/lib/accounts/administration";
import {
  approveConnection,
  changeConnection,
  denyConnection,
  endConnection,
  listConnections,
  readConnectionRequest,
  renameConnection,
  type ConnectionInput,
} from "@/lib/assistants";
import { allowAssistant } from "@/lib/assistants/settings";
import { authenticateAssistant } from "@/lib/assistants/access";
import { authenticateRequest } from "@/lib/api/auth";
import { getAuth } from "@/lib/auth/server";
import { answerMcp } from "@/lib/mcp/route";
import { changeApiToken, listApiTokens, revokeApiToken } from "@/lib/tokens";
import {
  CHATGPT,
  CHATGPT_SINGLE,
  CLAUDE,
  CLAUDE_CODE,
  fakeAssistant,
  strangeKey,
} from "../fake-assistants";
import { MODERN, messageOf, rpc, type Answer } from "./mcp-client";
import {
  acting,
  actor,
  admin,
  call,
  ids,
  openSessions,
  role,
  setUp,
  sql,
  status,
  team,
  tearDown,
  ws,
  type Name,
} from "./persoenlicher-bereich-daten";
import { driverDates } from "./psql-db";
import { baseUrl, psql } from "./stack";

// Assistants sign in with the real Better Auth and the real database. The server they talk to runs in this process: that
// of the stack would ask the providers of the assistants for their documents, and has no way around that.
vi.mock("@/lib/db", async () => import("./psql-db"));
// The log leaves out what an error says, and a failed test needs just that.
const faults = vi.hoisted((): unknown[] => []);
vi.mock("@/lib/log", async (original) => {
  const real = await original<typeof import("@/lib/log")>();
  return {
    ...real,
    errorFields: (error: unknown) => {
      faults.push(error);
      return real.errorFields(error);
    },
  };
});
vi.mock("@/lib/assistants/fetch", async () => ({
  fetchDocument: (await import("../fake-assistants")).fetchFakeDocument,
}));

const ORIGIN = "https://qatlas-one.test";
const SECRET = "s".repeat(40);

const cookieOf = (who: Name) => {
  // openSessions gives a session the id of its account as token.
  const token = ids[who];
  const signature = createHmac("sha256", SECRET).update(token).digest("base64");
  return `__Secure-qatlas-one.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
};
const by = (who: Name) => new Headers({ cookie: cookieOf(who) });
const handle = (request: Request) => getAuth().handler(request);

/** The keys belong to the secret of this process: with those of another one neither could sign. */
const forgetServer = () =>
  admin(
    `DELETE FROM app.auth_jwks; DELETE FROM app.auth_oauth_client;
DELETE FROM app.auth_oauth_resource WHERE identifier = '${ORIGIN}/mcp';`,
  );

beforeAll(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  // That of the stack is for its own address.
  vi.stubEnv("HTML_PREVIEW_URL", undefined);
  driverDates.on = true;
  forgetServer();
  setUp();
  admin(`INSERT INTO app.auth_account (account_id, provider_id, user_id, password, updated_at)
  VALUES ('${ids.colleague}', 'credential', '${ids.colleague}', 'before', now());`);
  openSessions();
  // The stack compares the tables with what Better Auth expects before it answers anybody.
  (await getAuth().$context).checkSchema = undefined;
});
afterAll(() => {
  driverDates.on = false;
  tearDown();
  forgetServer();
  vi.unstubAllEnvs();
});

const here: ConnectionInput = {
  levels: { projects: "edit", knowledge: "edit", bases: "edit" },
  ...{ workspaceIds: [ws.own], projectIds: [], teamspaceIds: [], baseIds: [] },
};

async function ask(who: Name, clientId: string, changed = {}) {
  const assistant = fakeAssistant(clientId, ORIGIN, handle);
  const answer = await handle(
    new Request(assistant.signInUrl(changed), {
      headers: { cookie: cookieOf(who) },
    }),
  );
  expect(answer.status, await answer.clone().text()).toBe(302);
  const page = new URL(answer.headers.get("location")!, ORIGIN);
  return { ...assistant, page, request: page.search.slice(1) };
}
async function approve(who: Name, clientId: string, input = here) {
  const asked = await ask(who, clientId);
  expect(asked.page.pathname, asked.page.href).toBe("/verbinden");
  const result = await approveConnection(by(who), asked.request, input);
  if (result.status !== "connected") throw new Error(result.status);
  return { ...asked, ...result };
}
async function connect(who: Name, clientId: string, input = here) {
  const approved = await approve(who, clientId, input);
  const { status: code, body } = await approved.redeem(approved.url);
  expect(code, JSON.stringify(body)).toBe(200);
  return {
    ...approved,
    access: body.access_token,
    refresh: body.refresh_token,
  };
}
const isIn = async (access: string) =>
  (await authenticateAssistant(access)) !== null;
const failed = (error: string, code = 400) =>
  expect.objectContaining({
    status: code,
    body: expect.objectContaining({ error }),
  });

/** What the audit log of the workspace holds of a connection, the oldest first. */
const told = (connectionId: string): Record<string, unknown>[] =>
  JSON.parse(
    sql(`SELECT COALESCE(json_agg(json_build_object('actor', e.actor, 'account', e.account_id, 'title', i.title,
           'before', i.before, 'after', i.after, 'subject', i.subject_account_id) ORDER BY e.id), '[]')
           FROM app.audit_entry e JOIN app.audit_item i ON i.entry_id = e.id
          WHERE e.workspace_id = '${ws.own}' AND e.action = 'tokens' AND i.object_id = '${connectionId}'`),
  );
const kept = (connectionId: string) =>
  sql(`SELECT (SELECT count(*) FROM app.auth_oauth_refresh_token WHERE reference_id = '${connectionId}')
            + (SELECT count(*) FROM app.auth_oauth_consent WHERE reference_id = '${connectionId}')`);
/** Back to where nobody has used it for so long. */
const unusedSince = (connectionId: string, interval: string) =>
  admin(
    `UPDATE app.api_token SET last_used_at = now() - interval '${interval}' WHERE id = '${connectionId}';`,
  );

describe("signing in", () => {
  it.each([CLAUDE, CLAUDE_CODE, CHATGPT, CHATGPT_SINGLE])(
    "connects %s for what the person chose",
    async (clientId) => {
      const it = await connect("member", clientId);
      expect(await authenticateAssistant(it.access)).toEqual({
        actor: { accountId: ids.member, tokenId: it.connectionId },
        readOnly: false,
        chat: "none",
        rights: {
          delete: false,
          export: false,
          import: false,
          automate: false,
        },
        limits: { requests: null, changes: null, concurrent: null },
      });
      const next = await it.renew(it.refresh);
      expect(next.status, JSON.stringify(next)).toBe(200);
      expect(
        (await authenticateAssistant(next.body.access_token))?.actor.tokenId,
      ).toBe(it.connectionId);
      expect(told(it.connectionId)).toEqual([
        expect.objectContaining({
          ...{ actor: "person", account: ids.member, subject: ids.member },
          before: null,
          after: {
            ...{ readOnly: false, places: null, assistant: clientId },
            levels: here.levels,
            withheld: ["delete", "export", "import"],
          },
        }),
      ]);
      expect(await endConnection(by("member"), it.connectionId)).toEqual({
        status: "revoked",
      });
    },
  );

  it("refuses what does not belong to the request", async () => {
    const back = async (clientId: string, changed: object) =>
      (await ask("member", clientId, changed)).page.searchParams.get("error");
    for (const clientId of [CLAUDE, CHATGPT]) {
      expect(await back(clientId, { code_challenge: undefined })).toBe(
        "invalid_request",
      );
    }
    expect(
      await back(CLAUDE, { redirect_uri: "https://example.org/callback" }),
    ).toBe("invalid_redirect");
    expect(await back(CLAUDE, { resource: "https://example.org/mcp" })).toBe(
      "invalid_target",
    );
    const unknown = { client_id: "https://example.org/client.json" };
    expect((await ask("member", CLAUDE, unknown)).page.href).toBe(
      `${ORIGIN}/verbinden?error=unknown_assistant`,
    );
    const count = () =>
      sql(
        `SELECT count(*) FROM app.api_token WHERE user_id = '${ids.guest}' AND client_id IS NOT NULL`,
      );
    const asked = await ask("guest", CLAUDE);
    expect(await readConnectionRequest(by("guest"), asked.request)).toEqual({
      status: "ok",
      request: {
        assistant: { key: "claude", name: "Claude", provider: "Anthropic" },
        redirectUri: asked.redirectUri,
      },
    });
    const denied = await denyConnection(by("guest"), asked.request);
    if (denied.status !== "denied") throw new Error(denied.status);
    expect(new URL(denied.url).searchParams.get("error")).toBe("access_denied");
    // Of a workspace or a place that the account does not see.
    for (const choice of [
      { ...here, workspaceIds: [ws.other] },
      { ...here, workspaceIds: [], projectIds: [team.project] },
    ]) {
      expect(
        await approveConnection(by("guest"), asked.request, choice),
      ).toEqual({ status: "invalid_scope" });
    }
    expect(count()).toBe("0");
  });

  it("asks an assistant with a key for a new proof each time", async () => {
    const it = await approve("friend", CHATGPT);
    const now = Math.floor(Date.now() / 1000);
    for (const [proof, code] of [
      [it.assertion({}, strangeKey), 401],
      [it.assertion({ aud: "https://example.org/token" }), 401],
      [it.assertion({ iat: now - 180, exp: now - 120 }), 401],
    ] as const) {
      expect(await it.redeem(it.url, it.proof(proof))).toEqual(
        failed("invalid_client", code),
      );
    }
    const used = it.proof();
    const { status: code, body } = await it.redeem(it.url, used);
    expect(code, JSON.stringify(body)).toBe(200);
    expect(await it.renew(body.refresh_token, used)).toEqual(
      failed("invalid_client"),
    );
    expect((await it.renew(body.refresh_token)).status).toBe(200);
  });
});

describe("a connection", () => {
  it("is no token: nothing of it opens the API, and nobody sees it among them", async () => {
    const it = await connect("owner", CLAUDE);
    const stored = sql(
      `SELECT token_hash FROM app.api_token WHERE id = '${it.connectionId}'`,
    );
    expect(stored).toMatch(/^assistant:/);
    for (const token of [
      ...[it.access, it.refresh, it.connectionId, stored],
      stored.slice("assistant:".length),
    ]) {
      expect(await status(call({ token }, "GET", "/me")), token).toBe(401);
    }
    // The database takes no hash of a value for one.
    expect(() =>
      admin(
        `UPDATE app.api_token SET token_hash = repeat('a', 64) WHERE id = '${it.connectionId}';`,
      ),
    ).toThrow();
    const tokens = await listApiTokens(by("owner"));
    if (tokens.status !== "ok") throw new Error(tokens.status);
    expect(tokens.tokens.map(({ id }) => id)).not.toContain(it.connectionId);
    expect(await revokeApiToken(by("owner"), it.connectionId)).toEqual({
      status: "not_found",
    });
    expect(
      await changeApiToken(by("owner"), it.connectionId, {
        ...{ ...here, name: "x", version: 1, confirmed: [] },
      }),
    ).toEqual({ status: "not_found" });
    expect(await isIn(it.access)).toBe(true);
  });

  it("belongs to its person, who changes it for the next call", async () => {
    const it = await connect("colleague", CLAUDE);
    const list = async (who: Name) => {
      const found = await listConnections(by(who));
      if (found.status !== "ok") throw new Error(found.status);
      return found.connections;
    };
    const mine = (await list("colleague"))[0]!;
    expect(mine).toMatchObject({
      ...{ id: it.connectionId, version: 1, revokedAt: null },
      assistant: { name: "Claude", provider: "Anthropic" },
      ...{ excludesPersonal: true, scope: { workspaces: [{ id: ws.own }] } },
    });
    expect(mine.agent.name).toBe("Claude");
    const input = {
      ...{ ...here, version: 1, confirmed: [] },
      levels: { projects: "read", knowledge: "none", bases: "read" },
    } as const;
    expect((await list("admin")).map(({ id }) => id)).not.toContain(mine.id);
    expect(await changeConnection(by("admin"), mine.id, input)).toEqual({
      status: "not_found",
    });
    expect(await endConnection(by("admin"), mine.id)).toEqual({
      status: "not_found",
    });
    expect(await changeConnection(by("colleague"), mine.id, input)).toEqual(
      expect.objectContaining({ status: "changed" }),
    );
    expect(await authenticateAssistant(it.access)).toMatchObject({
      readOnly: true,
    });
    // More than before only with a confirmation.
    expect(
      await changeConnection(by("colleague"), mine.id, {
        ...{ ...here, version: 2, confirmed: [] },
      }),
    ).not.toMatchObject({ status: "changed" });
    expect(told(mine.id)).toMatchObject([
      { before: null },
      {
        before: { readOnly: false, assistant: CLAUDE },
        after: { readOnly: true, assistant: CLAUDE, levels: input.levels },
      },
    ]);
  });

  it("has a name of its own, which only its person changes, and which leaves the agent's alone", async () => {
    const mine = async (id: string) => {
      const found = await listConnections(by("colleague"));
      if (found.status !== "ok") throw new Error(found.status);
      return found.connections.find((one) => one.id === id)!;
    };
    // Without a name it is called as its assistant.
    const plain = await connect("colleague", CLAUDE_CODE);
    const agentOf = (await mine(plain.connectionId)).agent;
    expect(await mine(plain.connectionId)).toMatchObject({
      name: "Claude Code",
    });

    const named = await connect("colleague", CLAUDE_CODE, {
      ...here,
      name: "  Notebook Büro ",
    });
    const { agent } = await mine(named.connectionId);
    expect((await mine(named.connectionId)).name).toBe("Notebook Büro");
    expect(agent.name).toMatch(/^Claude Code/);

    for (const name of ["   ", "x".repeat(61)]) {
      const asked = await ask("colleague", CLAUDE_CODE);
      expect(
        await approveConnection(by("colleague"), asked.request, {
          ...here,
          name,
        }),
      ).toEqual({ status: "invalid_name" });
      expect(
        await renameConnection(by("colleague"), named.connectionId, name),
      ).toEqual({ status: "invalid_name" });
    }

    expect(
      await renameConnection(by("admin"), named.connectionId, "Fremd"),
    ).toEqual({ status: "not_found" });
    expect(
      await renameConnection(
        new Headers({ authorization: `Bearer ${named.access}` }),
        named.connectionId,
        "Selbst",
      ),
    ).toEqual({ status: "token_not_allowed" });
    expect(
      await renameConnection(by("colleague"), named.connectionId, "Rechner"),
    ).toEqual({ status: "renamed" });

    // Renewing the access and changing what it may do keep the name.
    const renewed = await named.renew(named.refresh);
    expect(renewed.status).toBe(200);
    const { version } = await mine(named.connectionId);
    expect(
      await changeConnection(by("colleague"), named.connectionId, {
        ...{ ...here, version, confirmed: [] },
        levels: { projects: "read", knowledge: "read", bases: "read" },
      }),
    ).toMatchObject({ status: "changed" });
    await connect("colleague", CLAUDE_CODE);
    expect(await mine(named.connectionId)).toMatchObject({
      name: "Rechner",
      agent,
    });
    expect((await mine(plain.connectionId)).agent).toEqual(agentOf);

    // An ended one does not change any more.
    await endConnection(by("colleague"), named.connectionId);
    expect(
      await renameConnection(by("colleague"), named.connectionId, "Danach"),
    ).toEqual({ status: "not_found" });
  });

  it("ends for the next call, and the next one goes on as the same agent", async () => {
    const it = await connect("admin", CLAUDE);
    const second = await connect("admin", CLAUDE);
    expect(await endConnection(by("admin"), it.connectionId)).toEqual({
      status: "revoked",
    });
    expect(await isIn(it.access)).toBe(false);
    expect(await it.renew(it.refresh)).toEqual(failed("invalid_grant"));
    expect(kept(it.connectionId)).toBe("0");
    expect(told(it.connectionId).at(-1)).toMatchObject({
      ...{ actor: "person", account: ids.admin, after: null },
      before: { assistant: CLAUDE },
    });
    expect(await isIn(second.access)).toBe(true);
    const third = await connect("admin", CLAUDE);
    const agentOf = (connectionId: string) =>
      sql(`SELECT agent_id FROM app.api_token WHERE id = '${connectionId}'`);
    expect(agentOf(third.connectionId)).toBe(agentOf(it.connectionId));
    expect(agentOf(second.connectionId)).not.toBe(agentOf(it.connectionId));
  });

  it("ends alone when its access is used a second time", async () => {
    const it = await connect("friend", CLAUDE_CODE);
    const other = await connect("friend", CLAUDE_CODE);
    const next = await it.renew(it.refresh);
    expect(next.status).toBe(200);
    // The assistant did not get the answer.
    expect((await it.renew(it.refresh)).body.refresh_token).toBe(
      next.body.refresh_token,
    );
    admin(`UPDATE app.auth_oauth_refresh_token
  SET rotation_replay_expires_at = now() - interval '1 second', revoked = now() - interval '1 minute'
  WHERE reference_id = '${it.connectionId}' AND revoked IS NOT NULL;`);
    expect(await it.renew(it.refresh)).toEqual(failed("invalid_grant"));
    expect(await isIn(next.body.access_token)).toBe(false);
    expect(await it.renew(next.body.refresh_token)).toEqual(
      failed("invalid_grant"),
    );
    expect(told(it.connectionId).at(-1)).toMatchObject({
      ...{ actor: "system", account: null, after: { cause: "reused" } },
    });
    expect(await isIn(other.access)).toBe(true);
    expect((await other.renew(other.refresh)).status).toBe(200);
    // The code as well.
    expect(await other.redeem(other.url)).toEqual(failed("invalid_grant"));
    expect(await isIn(other.access)).toBe(false);
  });

  it("ends after 90 days without use, which each use begins anew", async () => {
    const it = await connect("friend", CLAUDE);
    unusedSince(it.connectionId, "89 days");
    expect(await isIn(it.access)).toBe(true);
    expect(
      sql(
        `SELECT last_used_at > now() - interval '1 minute' FROM app.api_token WHERE id = '${it.connectionId}'`,
      ),
    ).toBe("t");
    unusedSince(it.connectionId, "91 days");
    expect(await isIn(it.access)).toBe(false);
    expect(await it.renew(it.refresh)).toEqual(failed("invalid_grant"));
    const token = sql(
      `SELECT count(*) FROM app.api_token WHERE client_id IS NULL AND revoked_at IS NULL AND user_id = '${ids.friend}'`,
    );
    psql("buketz_app", "SELECT app.tidy_assistant_connections()");
    expect(told(it.connectionId).at(-1)).toMatchObject({
      ...{ actor: "system", after: { cause: "unused" } },
    });
    expect(kept(it.connectionId)).toBe("0");
    expect(
      sql(
        `SELECT count(*) FROM app.api_token WHERE client_id IS NULL AND revoked_at IS NULL AND user_id = '${ids.friend}'`,
      ),
    ).toBe(token);
  });

  it("ends with a new password that ends all tokens, a lock and the account", async () => {
    const it = await connect("colleague", CLAUDE);
    const newPassword = (password: string, isRevoking: boolean) =>
      psql(
        "buketz_app",
        `UPDATE auth_account SET password = '${password}', revoke_tokens = ${isRevoking} WHERE user_id = '${ids.colleague}'`,
      );
    newPassword("second", false);
    expect(await isIn(it.access)).toBe(true);
    expect((await it.renew(it.refresh)).status).toBe(200);
    newPassword("third", true);
    expect(await isIn(it.access)).toBe(false);
    expect(kept(it.connectionId)).toBe("0");
    expect(told(it.connectionId).at(-1)).toMatchObject({
      after: { cause: "password" },
    });

    const locked = await connect("friend", CLAUDE);
    const early = await approve("friend", CLAUDE);
    expect(await lockAccount(by("instance"), ids.friend)).toEqual({
      status: "locked",
    });
    expect(await isIn(locked.access)).toBe(false);
    expect(await locked.renew(locked.refresh)).toEqual(failed("invalid_grant"));
    // The code that was already on its way.
    expect((await early.redeem(early.url)).status).not.toBe(200);
    expect(told(locked.connectionId).at(-1)).toMatchObject({
      ...{ account: ids.instance, after: { cause: "locked" } },
    });

    const gone = await connect("guest", CLAUDE);
    expect(await deleteAccount(by("instance"), ids.guest)).toMatchObject({
      status: "deleted",
    });
    expect(await isIn(gone.access)).toBe(false);
    expect(kept(gone.connectionId)).toBe("0");
  });

  it("keeps the runtime role from what would end those of others or open one without a consent", async () => {
    const it = await connect("owner", CLAUDE);
    psql(
      "buketz_app",
      `DELETE FROM auth_oauth_refresh_token WHERE user_id = '${ids.owner}'`,
    );
    expect((await it.renew(it.refresh)).status).toBe(200);
    expect(() =>
      psql(
        "buketz_app",
        `INSERT INTO auth_oauth_client (client_id, redirect_uris) VALUES ('https://example.org/x', '[]')`,
      ),
    ).toThrow();
  });
});

// In this process as well, because of the keys.
describe("the MCP endpoint", () => {
  const toEndpoint = async (
    headers: Record<string, string>,
    body: string | null,
    method = "POST",
  ): Promise<Answer> => {
    const answer = await answerMcp(
      new Request(`${ORIGIN}/mcp`, {
        ...{ method, body },
        headers: {
          Accept: "application/json, text/event-stream",
          "Content-Type": "application/json",
          host: new URL(ORIGIN).host,
          ...headers,
        },
      }),
    );
    return {
      status: answer.status,
      headers: Object.fromEntries(answer.headers),
      text: await answer.text(),
    };
  };
  const ask = (access: string, method: string, params = {}) => {
    const headers = { Authorization: `Bearer ${access}` };
    return rpc(headers, method, params, MODERN, toEndpoint);
  };
  const tool = async (access: string, name: string, input: object = {}) => {
    const params = { name, arguments: input };
    faults.length = 0;
    const answer = await ask(access, "tools/call", params);
    expect(answer.status, answer.text).toBe(200);
    expect(faults.map((it) => (it as Error).stack ?? it)).toEqual([]);
    const { result } = messageOf(answer);
    return {
      text: String(result.content[0].text),
      isError: result.isError === true,
    };
  };
  const challenge = `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`;
  const newTask = (title: string) => ({
    ...{ project: team.project, title },
    idempotencyKey: `assistant-${title}`,
  });

  it("lets an assistant read and write as its agent until it is disconnected", async () => {
    const hidden = randomUUID();
    // The person sees it, the connection does not reach there.
    admin(`INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
      VALUES ('${ws.other}', '${ids.member}', ${role("member")});
    INSERT INTO app.project (id, workspace_id, name) VALUES ('${hidden}', '${ws.other}', 'Anderswo');
    INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
      VALUES ('${hidden}', '${ws.other}', 'project', '${ids.member}', ${role("project_editor")});`);
    const it = await connect("member", CLAUDE);

    const listed = messageOf(await ask(it.access, "tools/list"));
    expect(listed.result.tools.length).toBeGreaterThan(5);
    const places = await tool(it.access, "list_places");
    expect(places.text).toContain(team.project);
    expect(places.text).not.toContain(hidden);
    expect(places.text).not.toContain("Anderswo");

    const made = await tool(it.access, "create_task", newTask("Tor"));
    expect(made.isError, made.text).toBe(false);
    const id = sql(
      `SELECT id FROM app.task WHERE workspace_id = '${ws.own}' AND title = 'Tor'`,
    );
    const history = await (
      await call("member", "GET", `/tasks/${id}/history`)
    ).json();
    expect(history.data[0].actor).toMatchObject({
      type: "agent",
      tokenName: expect.stringMatching(/^Claude/),
    });

    // Its access is for this endpoint alone.
    expect(await status(call({ token: it.access }, "GET", "/me"))).toBe(401);
    expect(
      await authenticateRequest(
        new Headers({ authorization: `Bearer ${it.access}` }),
      ),
    ).toBeNull();

    await endConnection(by("member"), it.connectionId);
    const refused = await ask(it.access, "tools/list");
    expect(refused.status).toBe(401);
    expect(refused.headers["www-authenticate"]).toBe(
      `${challenge}, error="invalid_token"`,
    );
  });

  it("lets an assistant write to its person without a channel", async () => {
    const it = await connect("member", CLAUDE, { ...here, chat: "write" });
    const sent = await tool(it.access, "write_chat_message", {
      ...{ workspace: ws.own, text: "Erledigt" },
      idempotencyKey: randomUUID(),
    });
    expect(sent.isError, sent.text).toBe(false);
    expect(
      sql(`SELECT p.user_id FROM app.chat_message m
             JOIN app.chat_with_agent p ON p.channel_id = m.channel_id
             JOIN app.api_token t ON t.agent_id = p.agent_id
            WHERE t.id = '${it.connectionId}'`),
    ).toBe(ids.member);
  });

  it("keeps an assistant that may only read from writing", async () => {
    const levels = { projects: "read", knowledge: "read", bases: "read" };
    const it = await connect("admin", CLAUDE, {
      ...here,
      levels: levels as ConnectionInput["levels"],
    });
    const made = await tool(it.access, "create_task", newTask("Zaun"));
    expect(made).toMatchObject({ isError: true });
    expect(made.text).toContain("token_rights");
  });

  it("asks everybody else to sign in", async () => {
    const without = await toEndpoint({}, "{}");
    expect(without.status).toBe(401);
    expect(without.headers["www-authenticate"]).toBe(challenge);

    const it = await connect("owner", CLAUDE);
    const signed = await (
      getAuth().api as unknown as {
        signJWT: (input: object) => Promise<{ token: string }>;
      }
    ).signJWT({
      body: {
        payload: {
          ...{ sub: ids.owner, azp: CLAUDE, connection: it.connectionId },
          aud: "https://example.org/mcp",
        },
      },
    });
    expect((await ask(signed.token, "tools/list")).status).toBe(401);
    expect((await ask(it.access, "tools/list")).status).toBe(200);
  });
});

describe("a workspace that keeps a provider out", () => {
  const hidden = randomUUID();
  const everywhere: ConnectionInput = {
    ...here,
    allWorkspaces: true,
    workspaceIds: [],
  };

  beforeAll(() => {
    // The new password of an earlier test has ended the session of the colleague.
    admin(`INSERT INTO app.auth_session (id, expires_at, token, updated_at, user_id)
      SELECT id, now() + interval '1 hour', id, now(), id FROM app.auth_user WHERE id = '${ids.colleague}'
      ON CONFLICT (id) DO NOTHING;
    UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${ids.owner}';
    INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${ids.owner}', true);
    INSERT INTO app.workspace_member (workspace_id, user_id, role_id)
      VALUES ('${ws.other}', '${ids.colleague}', ${role("member")});
    INSERT INTO app.project (id, workspace_id, name) VALUES ('${hidden}', '${ws.other}', 'Nebenan');
    INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
      VALUES ('${hidden}', '${ws.other}', 'project', '${ids.colleague}', ${role("project_editor")});`);
  });

  const set = (allowed: boolean, provider = "claude") =>
    allowAssistant(actor("owner"), ws.own, { provider, allowed });

  /** What the token sees of the two workspaces, through the policies that every read goes through. */
  const seen = (tokenId: string) =>
    acting(
      "colleague",
      `SELECT set_config('buketz.acting_token', '${tokenId}', true) \\g /dev/null
SELECT concat_ws(',',
  (SELECT count(*) FROM app.workspace WHERE id = '${ws.own}'),
  (SELECT count(*) FROM app.project WHERE workspace_id = '${ws.own}'),
  (SELECT count(*) FROM app.page WHERE workspace_id = '${ws.own}'),
  (SELECT count(*) FROM app.task WHERE workspace_id = '${ws.own}'),
  (SELECT count(*) FROM app.file WHERE workspace_id = '${ws.own}'),
  (SELECT count(*) FROM app.places_with_permission('project.view') p (id)
    JOIN app.place pl ON pl.id = p.id WHERE pl.workspace_id = '${ws.own}'),
  app.count_hidden_links('task', '${team.task}'),
  (SELECT count(*) FROM app.project WHERE id = '${hidden}'));`,
    )
      .trim()
      .split("\n")
      .at(-1)!;
  const NOTHING = /^0,0,0,0,0,0,0,/;

  it("shuts its connections out from the next call on, and lets them in again", async () => {
    const all = await connect("colleague", CLAUDE, everywhere);
    const single = await connect("colleague", CLAUDE_CODE, {
      ...here,
      workspaceIds: [],
      projectIds: [team.project],
    });
    const other = await connect("colleague", CHATGPT, everywhere);
    // An earlier test has ended the tokens of the colleague.
    const plain = sql(
      `INSERT INTO app.api_token (user_id, name, token_hash, prefix)
       VALUES ('${ids.colleague}', 'plain', encode(sha256('${randomUUID()}'), 'hex'), 'x') RETURNING id`,
    );
    const before = [all, single, other].map((it) => seen(it.connectionId));
    const plainBefore = seen(plain);
    expect(before[0]).not.toMatch(NOTHING);
    expect(before[1]).not.toMatch(NOTHING);

    expect(await set(false)).toEqual({ status: "changed" });
    expect(seen(all.connectionId)).toMatch(/^0,0,0,0,0,0,0,1$/);
    expect(seen(single.connectionId)).toMatch(/^0,0,0,0,0,0,0,0$/);
    expect(seen(other.connectionId)).toBe(before[2]);
    expect(seen(plain)).toBe(plainBefore);
    expect(await isIn(all.access)).toBe(true);

    // Nobody chooses it anew.
    const asked = await ask("colleague", CLAUDE);
    expect(
      await approveConnection(by("colleague"), asked.request, here),
    ).toEqual({ status: "blocked_assistant" });
    const elsewhere = await connect("colleague", CLAUDE, {
      ...here,
      workspaceIds: [ws.other],
    });
    expect(
      await changeConnection(by("colleague"), elsewhere.connectionId, {
        ...{ ...here, workspaceIds: [ws.other, ws.own] },
        ...{ version: 1, confirmed: [] },
      }),
    ).toEqual({ status: "blocked_assistant" });

    expect(await set(true)).toEqual({ status: "changed" });
    expect([all, single, other].map((it) => seen(it.connectionId))).toEqual(
      before,
    );
  });

  it("is decided by its owners alone, and the log tells of it", async () => {
    for (const who of ["member", "admin", "outsider"] as const) {
      expect(
        (
          await allowAssistant(actor(who), ws.own, {
            provider: "claude",
            allowed: false,
          })
        ).status,
        who,
      ).not.toBe("changed");
    }
    expect(
      acting(
        "member",
        `SELECT app.change_assistant_access('${ws.own}', 'claude', false);`,
      ),
    ).toMatch(/only an owner/);
    expect(
      (
        await allowAssistant(actor("owner"), ws.other, {
          provider: "claude",
          allowed: false,
        })
      ).status,
    ).not.toBe("changed");

    await set(false, "chatgpt");
    await set(true, "chatgpt");
    const logged = sql(
      `SELECT concat_ws(' ', i.before, i.after) FROM app.audit_entry e
         JOIN app.audit_item i ON i.entry_id = e.id
        WHERE e.workspace_id = '${ws.own}' AND e.action = 'settings' AND i.after ? 'blockedAssistants'
        ORDER BY e.id DESC LIMIT 2`,
    ).split("\n");
    expect(logged).toEqual([
      '{"blockedAssistants": ["chatgpt"]} {"blockedAssistants": []}',
      '{"blockedAssistants": []} {"blockedAssistants": ["chatgpt"]}',
    ]);
  });
});

describe("the server of the stack", () => {
  const get = (path: string, init?: RequestInit) =>
    fetch(new URL(path, baseUrl), { redirect: "manual", ...init });

  it("tells assistants where and how they sign in", async () => {
    const { origin } = new URL(baseUrl);
    for (const path of ["", "/mcp"]) {
      const resource = await get(
        `/.well-known/oauth-protected-resource${path}`,
      );
      expect(resource.status).toBe(200);
      expect(await resource.json()).toMatchObject({
        ...{ resource: `${origin}/mcp`, authorization_servers: [origin] },
      });
      const server = await get(
        `/.well-known/oauth-authorization-server${path}`,
      );
      expect(server.status).toBe(200);
      expect(await server.json()).toMatchObject({
        issuer: origin,
        authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
        token_endpoint: `${origin}/api/auth/oauth2/token`,
      });
    }
  });

  it("knows no other assistants and registers none", async () => {
    const unknown = await get(
      "/api/auth/oauth2/authorize?client_id=https://example.org/client.json",
    );
    expect(unknown.status).toBe(302);
    expect(unknown.headers.get("location")).toContain(
      "/verbinden?error=unknown_assistant",
    );
    for (const path of ["register", "consent", "introspect", "revoke"]) {
      const answer = await get(`/api/auth/oauth2/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: "{}",
      });
      expect(answer.status, path).toBe(404);
    }
  });
});
