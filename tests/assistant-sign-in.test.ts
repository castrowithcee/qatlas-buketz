import { createHmac, randomUUID } from "node:crypto";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConnectionInput } from "@/lib/assistants";
import { connectPathFor } from "@/lib/auth/connect-return";
import {
  CHATGPT,
  CHATGPT_SINGLE,
  CLAUDE,
  CLAUDE_CODE,
  fakeAssistant,
  fetched,
  fetchFakeDocument,
  strangeKey,
} from "./fake-assistants";

// The protocol with the real Better Auth, on tables in memory. What the database does with connections is played here,
// and tested with the real one in tests/integration/assistenten.test.ts.

const ORIGIN = "https://qatlas-one.test";
const SECRET = "s".repeat(40);
const ACCOUNT = randomUUID();
const SESSION = "session-token";

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let connections: Map<string, { clientId: string; ended: boolean }>;

const endConnection = (id: string) => {
  connections.get(id)!.ended = true;
  tables.auth_oauth_refresh_token = tables.auth_oauth_refresh_token!.filter(
    (row) => row.reference_id !== id,
  );
};
const query = vi.fn(async (text: string, values: unknown[] = []) => {
  const [first, second] = values as string[];
  if (text.includes("app.use_assistant_connection")) {
    const known = connections.get(first!);
    const rows =
      known && !known.ended && second === ACCOUNT
        ? [
            {
              clientId: known.clientId,
              readOnly: false,
              chat: "none",
              rights: {},
              limits: {},
            },
          ]
        : [];
    return { rows, rowCount: rows.length };
  }
  if (text.includes("app.end_reused_connection")) {
    for (const row of tables.auth_oauth_refresh_token!) {
      const isReused =
        row.token === first &&
        row.revoked &&
        (row.rotation_replay_expires_at as Date) < new Date();
      if (isReused || row.authorization_code_id === second) {
        endConnection(row.reference_id as string);
      }
    }
    return { rows: [], rowCount: 1 };
  }
  if (text.includes("AS open")) return { rows: [{ open: true }], rowCount: 1 };
  throw new Error(`unexpected: ${text}`);
});
vi.mock("@/lib/db", () => ({
  query,
  getPool: () => memoryAdapter(tables),
  withActingAccount: vi.fn(),
}));
vi.mock("@/lib/assistants/fetch", () => ({ fetchDocument: fetchFakeDocument }));
vi.mock("@/lib/tokens", () => ({
  SUMMARY_COLUMNS: "",
  humanAccount: async () => ({ ok: true }),
  addToken: async (_: Headers, _input: object, key: { clientId: string }) => {
    const id = randomUUID();
    connections.set(id, { clientId: key.clientId, ended: false });
    return { status: "created", summary: { id } };
  },
  revokeToken: async (_: Headers, id: string) => endConnection(id),
}));

let app: typeof import("@/lib/assistants") &
  typeof import("@/lib/assistants/access") &
  typeof import("@/lib/assistants/metadata") &
  typeof import("@/lib/auth/server");

beforeEach(async () => {
  vi.stubEnv("PUBLIC_URL", ORIGIN);
  vi.stubEnv("BETTER_AUTH_SECRET", SECRET);
  vi.resetModules();
  const names = ["user", "session", "account", "verification", "two_factor"];
  const oauth = ["client", "resource", "client_resource", "refresh_token"];
  oauth.push("access_token", "consent", "client_assertion");
  tables = Object.fromEntries(
    [...names, "jwks", ...oauth.map((name) => `oauth_${name}`)].map((name) => [
      `auth_${name}`,
      [],
    ]),
  );
  tables.auth_user!.push({
    id: ACCOUNT,
    name: "Anna",
    email: "a@example.test",
  });
  tables.auth_session!.push({
    id: randomUUID(),
    token: SESSION,
    user_id: ACCOUNT,
    created_at: new Date(),
    updated_at: new Date(),
    expires_at: new Date(Date.now() + 3_600_000),
  });
  connections = new Map();
  fetched.length = 0;
  app = {
    ...(await import("@/lib/assistants")),
    ...(await import("@/lib/assistants/access")),
    ...(await import("@/lib/assistants/metadata")),
    ...(await import("@/lib/auth/server")),
  };
});

afterEach(() => void vi.useRealTimers());
const later = (seconds: number) => {
  const time = Date.now() + seconds * 1000;
  vi.useFakeTimers({ toFake: ["Date"], now: time });
};

const signature = createHmac("sha256", SECRET).update(SESSION).digest("base64");
const cookie = `__Secure-qatlas-one.session_token=${encodeURIComponent(`${SESSION}.${signature}`)}`;
const signedIn = new Headers({ cookie });
const handle = (request: Request) => app.getAuth().handler(request);
const assistant = (clientId: string) => fakeAssistant(clientId, ORIGIN, handle);
const choice: ConnectionInput = {
  levels: { projects: "edit", knowledge: "edit", bases: "edit" },
  ...{ workspaceIds: [], projectIds: [], teamspaceIds: [], baseIds: [] },
};

/** Where the browser is sent to. */
async function open(url: string, headers: HeadersInit = { cookie }) {
  const answer = await handle(new Request(url, { headers }));
  expect(answer.status, await answer.clone().text()).toBe(302);
  return new URL(answer.headers.get("location")!, ORIGIN);
}
async function connect(clientId: string, changed = {}) {
  const from = assistant(clientId);
  const page = await open(from.signInUrl(changed));
  expect(page.pathname, page.href).toBe("/verbinden");
  const result = await app.approveConnection(
    signedIn,
    page.search.slice(1),
    choice,
  );
  if (result.status !== "connected") throw new Error(result.status);
  return { ...from, ...result, request: page.search.slice(1) };
}

describe("an assistant", () => {
  it.each([CLAUDE, CLAUDE_CODE, CHATGPT, CHATGPT_SINGLE])(
    "gets in with the consent and renews its access: %s",
    async (clientId) => {
      const it = await connect(clientId);
      const answer = new URL(it.url);
      expect(it.url.startsWith(it.redirectUri)).toBe(true);
      expect(answer.searchParams.get("state")).toBe(it.state);
      expect(answer.searchParams.get("iss")).toBe(ORIGIN);
      const first = await it.redeem(it.url);
      expect(first, JSON.stringify(first)).toMatchObject({
        status: 200,
        body: { token_type: "Bearer", scope: "mcp offline_access" },
      });
      const access = await app.authenticateAssistant(first.body.access_token);
      expect(access?.actor).toEqual({
        accountId: ACCOUNT,
        tokenId: it.connectionId,
      });
      const second = await it.renew(first.body.refresh_token);
      expect(second.status, JSON.stringify(second)).toBe(200);
      expect(second.body.refresh_token).not.toBe(first.body.refresh_token);
      expect(
        (await app.authenticateAssistant(second.body.access_token))?.actor
          .tokenId,
      ).toBe(it.connectionId);
    },
  );
});

/** Connected and signed in for the first time. */
async function signIn(clientId: string) {
  const from = await connect(clientId);
  const { status, body } = await from.redeem(from.url);
  expect(status, JSON.stringify(body)).toBe(200);
  return { ...from, access: body.access_token, refresh: body.refresh_token };
}
const isIn = async (access: string) =>
  (await app.authenticateAssistant(access)) !== null;
const errorOf = (page: URL) => page.searchParams.get("error");
const failed = (error: string, status = 400) =>
  expect.objectContaining({ status, body: expect.objectContaining({ error }) });

describe("the way to a connection", () => {
  it("has a few open endpoints and no other", async () => {
    const auth = app.getAuth();
    const added = new Set(
      (
        (await auth.$context).options.plugins as unknown as {
          id: string;
          endpoints?: Record<string, { path?: string }>;
        }[]
      )
        .filter(({ id }) => id !== "two-factor")
        .flatMap(({ endpoints }) => Object.values(endpoints ?? {}))
        .flatMap(({ path }) => path ?? []),
    );
    expect(added.size).toBeGreaterThan(30);
    const reached = new Set<string>();
    const form = "application/x-www-form-urlencoded";
    for (const path of [...added, "/oauth2/%63onsent", "/oauth2/consent/"]) {
      for (const [method, type] of [
        ...[["GET"], ["PATCH"], ["DELETE"]],
        ...[
          ["POST", "application/json"],
          ["POST", form],
        ],
      ]) {
        const answer = await handle(
          new Request(`${ORIGIN}/api/auth${path.replace(/:\w+/g, "x")}`, {
            method,
            headers: {
              ...{ cookie, origin: ORIGIN },
              ...(type && { "Content-Type": type }),
            },
            body: type && (type === form ? "a=b" : "{}"),
          }),
        );
        if (answer.status !== 404) reached.add(`${method} ${path}`);
      }
    }
    expect([...reached].sort()).toEqual([
      "GET /jwks",
      "GET /oauth2/authorize",
      "POST /oauth2/authorize",
      "POST /oauth2/token",
    ]);
  });

  it("leads over the sign-in to the page that connects, and is told as it is", async () => {
    const claude = assistant(CLAUDE);
    const page = await open(claude.signInUrl(), {});
    expect(page.pathname).toBe("/anmelden");
    const request = page.search.slice(1);
    expect(await app.readConnectionRequest(signedIn, request)).toEqual({
      status: "ok",
      request: {
        assistant: { key: "claude", name: "Claude", provider: "Anthropic" },
        redirectUri: claude.redirectUri,
      },
    });
    const other = new URLSearchParams(request);
    other.set("client_id", CHATGPT);
    const more = `${request}&redirect_uri=https://example.org`;
    for (const changed of ["", "client_id=x", other.toString(), more]) {
      const refused = { status: "invalid_request" };
      expect(await app.readConnectionRequest(signedIn, changed)).toEqual(
        refused,
      );
      expect(await app.approveConnection(signedIn, changed, choice)).toEqual(
        refused,
      );
      expect(await app.denyConnection(signedIn, changed)).toEqual(refused);
    }
    later(3_601);
    expect(await app.approveConnection(signedIn, request, choice)).toEqual({
      status: "invalid_request",
    });
    expect(connections.size).toBe(0);
  });

  it("is closed to anybody else, without a look at their document", async () => {
    for (const clientId of [
      "https://example.org/client.json",
      "https://chatgpt.com/oauth/a/b/client.json",
      "somebody",
      undefined,
    ]) {
      const page = await open(
        assistant(CLAUDE).signInUrl({ client_id: clientId }),
      );
      expect(page.href).toBe(`${ORIGIN}/verbinden?error=unknown_assistant`);
      const other = clientId ?? "";
      expect(
        (await assistant(CLAUDE).renew("x", { client_id: other })).status,
      ).toBe(400);
    }
    expect(fetched).toEqual([]);
    expect(tables.auth_oauth_client).toEqual([]);
  });

  it("asks everybody for a proof of the code", async () => {
    for (const clientId of [CLAUDE, CHATGPT]) {
      for (const changed of [
        { code_challenge: undefined, code_challenge_method: undefined },
        { code_challenge_method: undefined },
        { code_challenge_method: "plain" },
        {
          ...{ code_challenge: undefined, code_challenge_method: undefined },
          ...{ scope: "openid", nonce: "n" },
        },
      ]) {
        const from = assistant(clientId);
        const answer = await open(from.signInUrl(changed));
        expect(answer.href.startsWith(from.redirectUri)).toBe(true);
        expect(errorOf(answer)).toBe("invalid_request");
      }
      const it = await connect(clientId);
      expect(await it.redeem(it.url, { code_verifier: undefined })).toEqual(
        failed("invalid_request"),
      );
      expect(
        await it.redeem(it.url, { code_verifier: "x".repeat(43) }),
      ).toEqual(failed("invalid_grant"));
    }
  });

  it("goes back only to an address of the assistant, and is for this server alone", async () => {
    for (const [clientId, redirectUri] of [
      [CLAUDE, "https://example.org/api/mcp/auth_callback"],
      [CLAUDE, "https://claude.ai/api/mcp/auth_callback/x"],
      [CLAUDE, undefined],
      [CLAUDE_CODE, "http://localhost:53682/other"],
      [CLAUDE_CODE, "https://localhost.example.org/callback"],
      [CLAUDE_CODE, "https://localhost/callback"],
    ] as const) {
      const page = await open(
        assistant(clientId).signInUrl({ redirect_uri: redirectUri }),
      );
      expect(page.origin + page.pathname, redirectUri).toBe(
        `${ORIGIN}/verbinden`,
      );
      expect(errorOf(page), redirectUri).toBe("invalid_redirect");
    }
    for (const resource of ["https://example.org/mcp", `${ORIGIN}/api/v1`]) {
      const back = await open(assistant(CLAUDE).signInUrl({ resource }));
      expect(errorOf(back), resource).toBe("invalid_target");
      const it = await connect(CLAUDE);
      expect(await it.redeem(it.url, { resource })).toEqual(
        failed("invalid_target"),
      );
    }
    // Without a word about it, it is for this one.
    const it = await connect(CLAUDE, { resource: undefined });
    const { body } = await it.redeem(it.url, { resource: undefined });
    expect(await isIn(body.access_token)).toBe(true);
  });

  it("can be refused", async () => {
    const claude = assistant(CLAUDE);
    const page = await open(claude.signInUrl());
    const result = await app.denyConnection(signedIn, page.search.slice(1));
    if (result.status !== "denied") throw new Error(result.status);
    const back = new URL(result.url);
    expect(back.href.startsWith(claude.redirectUri)).toBe(true);
    expect(errorOf(back)).toBe("access_denied");
    expect(back.searchParams.get("state")).toBe(claude.state);
    expect(connections.size).toBe(0);
  });

  it("needs a consent of its own each time, and one given here", async () => {
    const first = await signIn(CLAUDE);
    for (const prompt of [undefined, "none", "login"]) {
      const page = await open(assistant(CLAUDE).signInUrl({ prompt }));
      expect(page.pathname).toBe("/verbinden");
      expect(page.searchParams.has("code")).toBe(false);
    }
    // Neither past the app nor by a call that says nothing of a connection.
    const page = await open(assistant(CLAUDE).signInUrl());
    const body = { accept: true, oauth_query: page.search.slice(1) };
    for (const path of ["consent", "continue"]) {
      const answer = await handle(
        new Request(`${ORIGIN}/api/auth/oauth2/${path}`, {
          method: "POST",
          headers: {
            ...{ cookie, origin: ORIGIN, "Content-Type": "application/json" },
          },
          body: JSON.stringify(body),
        }),
      );
      expect(answer.status).toBe(404);
    }
    const { api } = app.getAuth() as unknown as {
      api: {
        oauth2Consent: (input: object) => Promise<{ url: string }>;
      };
    };
    const { url } = await api.oauth2Consent({
      headers: new Headers({ cookie }),
      body,
    });
    expect(url).toMatch(/^\/verbinden\?/);
    expect(connections.size).toBe(1);
    expect(await isIn(first.access)).toBe(true);
    // The sign-in takes no request further either.
    const signInAnswer = await handle(
      new Request(`${ORIGIN}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", origin: ORIGIN },
        body: JSON.stringify({
          ...{ email: "a@example.test", password: "x" },
          oauth_query: body.oauth_query,
        }),
      }),
    );
    expect(signInAnswer.status).toBe(400);
  });
});

describe("an assistant with a key", () => {
  // That each proof counts once is up to the primary key of the table, which this memory does not have.
  it("has to prove who it is", async () => {
    const it = await connect(CHATGPT);
    const redeem = (changed: Record<string, string | undefined>) =>
      it.redeem(it.url, changed);
    const old = Math.floor(Date.now() / 1000) - 120;
    for (const [assertion, status] of [
      [it.assertion({}, strangeKey), 401],
      [it.assertion({ aud: "https://example.org/token" }), 401],
      [it.assertion({ aud: `${ORIGIN}/mcp` }), 401],
      [it.assertion({ iat: old - 60, exp: old }), 401],
      [it.assertion({ iss: CHATGPT_SINGLE }), 401],
      [it.assertion({ sub: CHATGPT_SINGLE }), 400],
      [it.assertion({ jti: undefined }), 400],
      [it.assertion({ exp: old + 7_200 }), 400],
    ] as const) {
      expect(await redeem(it.proof(assertion))).toEqual(
        failed("invalid_client", status),
      );
    }
    expect(
      await redeem({
        ...{ client_assertion: undefined, client_assertion_type: undefined },
      }),
    ).toEqual(failed("invalid_client"));
    const { status, body } = await redeem({});
    expect(status).toBe(200);
    // The issuer stands for the endpoint as well.
    const other = it.proof(it.assertion({ aud: ORIGIN }));
    expect((await it.renew(body.refresh_token, other)).status).toBe(200);
  });
});

describe("the access of an assistant", () => {
  it("ends with the connection, also what would renew it", async () => {
    const it = await signIn(CLAUDE);
    const other = await signIn(CLAUDE);
    endConnection(it.connectionId);
    expect(await isIn(it.access)).toBe(false);
    expect(await it.renew(it.refresh)).toEqual(failed("invalid_grant"));
    expect(await isIn(other.access)).toBe(true);
    // Before it has got anything.
    const early = await connect(CLAUDE);
    endConnection(early.connectionId);
    expect(await early.redeem(early.url)).toEqual(failed("invalid_grant"));
  });

  it("goes on when the person signs out of the browser", async () => {
    const it = await signIn(CLAUDE);
    const answer = await handle(
      new Request(`${ORIGIN}/api/auth/sign-out`, {
        method: "POST",
        headers: { cookie, origin: ORIGIN },
      }),
    );
    expect(answer.status).toBe(200);
    expect(tables.auth_session).toEqual([]);
    // As the foreign key does.
    for (const row of tables.auth_oauth_refresh_token!) row.session_id = null;
    expect(await isIn(it.access)).toBe(true);
    const next = await it.renew(it.refresh);
    expect(next.status, JSON.stringify(next)).toBe(200);
    expect(await isIn(next.body.access_token)).toBe(true);
  });

  it("is renewed once, apart from a retry, and ends when somebody else has it too", async () => {
    const it = await signIn(CLAUDE);
    const other = await signIn(CLAUDE);
    const renewed = await it.renew(it.refresh);
    later(20);
    expect((await it.renew(it.refresh)).body.refresh_token).toBe(
      renewed.body.refresh_token,
    );
    expect(await isIn(renewed.body.access_token)).toBe(true);
    later(20);
    expect(await it.renew(it.refresh)).toEqual(failed("invalid_grant"));
    expect(await isIn(renewed.body.access_token)).toBe(false);
    expect(await it.renew(renewed.body.refresh_token)).toEqual(
      failed("invalid_grant"),
    );
    // The same assistant on another device.
    expect(await isIn(other.access)).toBe(true);
    expect((await other.renew(other.refresh)).status).toBe(200);
  });

  it("ends when the code comes a second time", async () => {
    const it = await signIn(CHATGPT);
    expect(await it.redeem(it.url)).toEqual(failed("invalid_grant"));
    expect(await isIn(it.access)).toBe(false);
  });

  it("is refused when it runs out, is for somebody else or not from here", async () => {
    const it = await signIn(CLAUDE);
    const api = app.getAuth().api as unknown as {
      signJWT: (input: object) => Promise<{ token: string }>;
    };
    const payload = {
      ...{ sub: ACCOUNT, aud: `${ORIGIN}/mcp`, azp: CLAUDE },
      connection: it.connectionId,
    };
    const signed = async (changed: object) =>
      (await api.signJWT({ body: { payload: { ...payload, ...changed } } }))
        .token;
    expect(await isIn(await signed({}))).toBe(true);
    for (const changed of [
      { aud: ORIGIN },
      { aud: [`${ORIGIN}/mcp`, "https://example.org"] },
      { iss: "https://example.org" },
      { exp: Math.floor(Date.now() / 1000) - 1 },
      { sub: randomUUID() },
      { azp: CHATGPT },
      { azp: "https://example.org" },
      { connection: undefined },
      { connection: randomUUID() },
      { cnf: { jkt: "x" } },
    ]) {
      expect(await isIn(await signed(changed)), JSON.stringify(changed)).toBe(
        false,
      );
    }
    const [head, body] = it.access.split(".");
    for (const other of [
      ...["", "x", "bkt_x", it.refresh, `${head}.${body}.`],
      `${Buffer.from('{"alg":"none"}').toString("base64url")}.${body}.`,
      it.assertion({ ...payload, iss: ORIGIN, exp: 9_999_999_999 }),
    ]) {
      expect(await isIn(other), other).toBe(false);
    }
    later(3_601);
    expect(await isIn(it.access)).toBe(false);
  });

  it("is nowhere in the tables, nor is the key that signs it", async () => {
    const it = await connect(CLAUDE);
    const code = new URL(it.url).searchParams.get("code")!;
    expect(JSON.stringify(tables)).not.toContain(code);
    const { body } = await it.redeem(it.url);
    const next = await it.renew(body.refresh_token);
    const stored = JSON.stringify(tables);
    for (const secret of [
      ...[body.access_token, body.refresh_token],
      ...[next.body.access_token, next.body.refresh_token],
    ]) {
      expect(stored).not.toContain(secret);
    }
    expect(tables.auth_jwks).toHaveLength(1);
    expect(tables.auth_jwks![0]!.private_key).not.toContain("kty");
    // No kind of access that only names a row.
    expect(tables.auth_oauth_access_token).toEqual([]);
  });
});

describe("what assistants read first", () => {
  const read = async (answer: Response) =>
    (await answer.json()) as Record<string, unknown>;

  it("names this server and only what is open", async () => {
    expect(await read(app.describeResource())).toEqual({
      resource: `${ORIGIN}/mcp`,
      resource_name: "Qatlas One",
      authorization_servers: [ORIGIN],
      bearer_methods_supported: ["header"],
      scopes_supported: ["mcp"],
    });
    const server = await read(await app.describeSignIn());
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/auth/oauth2/authorize`,
      token_endpoint: `${ORIGIN}/api/auth/oauth2/token`,
      jwks_uri: `${ORIGIN}/api/auth/jwks`,
      scopes_supported: ["mcp", "offline_access"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    });
    expect(
      Object.keys(server).filter((key) => key.endsWith("_endpoint")),
    ).toHaveLength(2);
  });

  it("is not there without TLS, where everything else goes on", async () => {
    const session = (origin: string) =>
      handle(
        new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }),
      );
    const signedInHere = await session(ORIGIN);
    expect(signedInHere.headers.has("set-auth-jwt")).toBe(false);
    for (const [origin, isThere] of [
      ["http://qatlas-one.example.org", false],
      ["http://192.168.1.5:27000", false],
      ["http://qatlas-one.localhost:27000", true],
      ["http://127.0.0.1:27010", true],
      ["http://localhost:3000", true],
    ] as const) {
      vi.resetModules();
      vi.stubEnv("PUBLIC_URL", origin);
      app = {
        ...app,
        ...(await import("@/lib/assistants")),
        ...(await import("@/lib/assistants/metadata")),
        ...(await import("@/lib/auth/server")),
      };
      expect((await session(origin)).status, origin).toBe(200);
      const status = isThere ? 200 : 404;
      expect(app.describeResource().status, origin).toBe(status);
      expect((await app.describeSignIn()).status, origin).toBe(status);
      const jwks = await handle(new Request(`${origin}/api/auth/jwks`));
      expect(jwks.status, origin).toBe(status);
    }
  });
});

describe("the sign-in that a request of an assistant asks for", () => {
  const asked = async () => {
    const page = await open(assistant(CLAUDE).signInUrl(), {});
    expect(page.pathname, page.href).toBe("/anmelden");
    return page.search.slice(1);
  };

  it("leads back to the page that connects, with the query as it came", async () => {
    const query = await asked();
    expect(await connectPathFor(query)).toBe(`/verbinden?${query}`);
  });

  it("leads nowhere for a query that was changed or is too old", async () => {
    const query = await asked();
    const changed = new URLSearchParams(query);
    changed.set("redirect_uri", "https://example.org/");
    for (const other of [changed.toString(), "next=/admin", ""]) {
      expect(await connectPathFor(other), other).toBeNull();
    }
    later(60 * 60 + 1);
    expect(await connectPathFor(query)).toBeNull();
  });
});
