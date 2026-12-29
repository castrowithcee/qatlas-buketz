import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteAccount, lockAccount } from "@/lib/accounts/administration";
import {
  approveConnection,
  changeConnection,
  denyConnection,
  endConnection,
  listConnections,
  readConnectionRequest,
  type ConnectionInput,
} from "@/lib/assistants";
import { authenticateAssistant } from "@/lib/assistants/access";
import { getAuth } from "@/lib/auth/server";
import { changeApiToken, listApiTokens, revokeApiToken } from "@/lib/tokens";
import {
  CHATGPT,
  CHATGPT_SINGLE,
  CLAUDE,
  CLAUDE_CODE,
  fakeAssistant,
  fetchFakeDocument,
  strangeKey,
} from "../fake-assistants";
import {
  admin,
  call,
  ids,
  openSessions,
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
vi.mock("@/lib/assistants/fetch", () => ({ fetchDocument: fetchFakeDocument }));

const ORIGIN = "https://buketz.test";
const SECRET = "s".repeat(40);

const cookieOf = (who: Name) => {
  // openSessions gives a session the id of its account as token.
  const token = ids[who];
  const signature = createHmac("sha256", SECRET).update(token).digest("base64");
  return `__Secure-buketz.session_token=${encodeURIComponent(`${token}.${signature}`)}`;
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
        rights: { delete: false, export: false, import: false },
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
        assistant: { name: "Claude", provider: "Anthropic" },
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
      ...{ excludesPersonal: true, workspaceIds: [ws.own] },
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
