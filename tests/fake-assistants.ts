import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
  randomUUID,
  type KeyObject,
} from "node:crypto";

/** Assistants as they are out there, for tests that sign one in. Nothing here asks their providers. */

export const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CLAUDE_CODE =
  "https://claude.ai/oauth/claude-code-client-metadata";
export const CHATGPT = "https://chatgpt.com/oauth/client.json";
/** With one way alone to prove who it is, where the other one names all it knows as well. */
export const CHATGPT_SINGLE = "https://chatgpt.com/oauth/single_1/client.json";
const CHATGPT_KEYS = "https://chatgpt.com/oauth/jwks.json";

const newKey = () => generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = newKey();
export const strangeKey = newKey().privateKey;

const chatGpt = (clientId: string) => ({
  client_id: clientId,
  client_uri: "https://chatgpt.com/",
  redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  client_name: "ChatGPT",
  logo_uri: "https://persistent.oaistatic.com/sonic/misc/openai-logo.png",
  token_endpoint_auth_method: "private_key_jwt",
  grant_types: [
    ...["authorization_code", "refresh_token"],
    "urn:ietf:params:oauth:grant-type:jwt-bearer",
  ],
  response_types: ["code"],
  token_endpoint_auth_signing_alg: "RS256",
  jwks_uri: CHATGPT_KEYS,
});

const DOCUMENTS: Record<string, object> = {
  [CLAUDE]: {
    client_id: CLAUDE,
    client_name: "Claude",
    client_uri: "https://claude.ai",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    grant_types: [
      ...["authorization_code", "refresh_token"],
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    ],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  [CLAUDE_CODE]: {
    client_id: CLAUDE_CODE,
    client_name: "Claude Code",
    client_uri: "https://claude.ai",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    application_type: "native",
    token_endpoint_auth_method: "none",
  },
  [CHATGPT]: {
    ...chatGpt(CHATGPT),
    client_ip_ranges_uri: "https://openai.com/chatgpt-connectors-oauth.json",
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
  },
  [CHATGPT_SINGLE]: chatGpt(CHATGPT_SINGLE),
  [CHATGPT_KEYS]: {
    keys: [
      {
        ...key.publicKey.export({ format: "jwk" }),
        ...{ kid: "key-1", use: "sig", alg: "RS256" },
      },
    ],
  },
};

/** What was asked for, in place of the internet. */
export const fetched: string[] = [];
export async function fetchFakeDocument(
  input: RequestInfo | URL,
): Promise<Response> {
  const url = String(input);
  fetched.push(url);
  const document = DOCUMENTS[url];
  return document
    ? Response.json(document, {
        headers: { "Cache-Control": "public, max-age=300" },
      })
    : new Response(null, { status: 404 });
}

const encoded = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
export function signJwt(
  payload: object,
  privateKey: KeyObject = key.privateKey,
) {
  const text = `${encoded({ alg: "RS256", kid: "key-1", typ: "JWT" })}.${encoded(payload)}`;
  const signature = createSign("RSA-SHA256").update(text).sign(privateKey);
  return `${text}.${signature.toString("base64url")}`;
}

const now = () => Math.floor(Date.now() / 1000);

export type TokenAnswer = {
  status: number;
  body: {
    access_token: string;
    refresh_token: string;
    token_type: string;
    scope: string;
    error?: string;
  };
};

/** An assistant that connects to `origin`, whose server answers through `handle`. */
export function fakeAssistant(
  clientId: string,
  origin: string,
  handle: (request: Request) => Promise<Response>,
) {
  const verifier = randomBytes(32).toString("base64url");
  const state = randomBytes(8).toString("hex");
  const redirectUri =
    {
      [CLAUDE]: "https://claude.ai/api/mcp/auth_callback",
      // It listens on a port that is free at that moment.
      [CLAUDE_CODE]: "http://localhost:53682/callback",
    }[clientId] ?? "https://chatgpt.com/connector_platform_oauth_redirect";
  const signs = clientId.startsWith("https://chatgpt.com/");

  const assertion = (changed: object = {}, privateKey?: KeyObject) =>
    signJwt(
      {
        ...{
          iss: clientId,
          sub: clientId,
          aud: `${origin}/api/auth/oauth2/token`,
        },
        ...{ jti: randomUUID(), iat: now(), exp: now() + 60 },
        ...changed,
      },
      privateKey,
    );
  const proof = (jwt = assertion()) => ({
    client_assertion: jwt,
    client_assertion_type:
      "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
  });

  async function token(
    fields: Record<string, string | undefined>,
  ): Promise<TokenAnswer> {
    const body = new URLSearchParams();
    for (const [name, value] of Object.entries({
      client_id: clientId,
      ...(signs && proof()),
      ...fields,
    })) {
      if (value !== undefined) body.set(name, value);
    }
    const answer = await handle(
      new Request(`${origin}/api/auth/oauth2/token`, { method: "POST", body }),
    );
    return {
      status: answer.status,
      body: (await answer.json()) as TokenAnswer["body"],
    };
  }

  return {
    clientId,
    redirectUri,
    state,
    assertion,
    proof,
    /** Where it sends the browser. An undefined parameter is left out. */
    signInUrl(changed: Record<string, string | undefined> = {}): string {
      const url = new URL("/api/auth/oauth2/authorize", origin);
      for (const [name, value] of Object.entries({
        response_type: "code",
        client_id: clientId,
        redirect_uri: redirectUri,
        state,
        scope: "mcp",
        code_challenge: createHash("sha256")
          .update(verifier)
          .digest("base64url"),
        code_challenge_method: "S256",
        resource: `${origin}/mcp`,
        ...changed,
      })) {
        if (value !== undefined) url.searchParams.set(name, value);
      }
      return url.href;
    },
    /** Exchanges the code in the address the browser came back with. */
    redeem: (
      answer: string,
      changed: Record<string, string | undefined> = {},
    ) =>
      token({
        grant_type: "authorization_code",
        code: new URL(answer).searchParams.get("code") ?? "",
        code_verifier: verifier,
        redirect_uri: redirectUri,
        resource: `${origin}/mcp`,
        ...changed,
      }),
    renew: (
      refreshToken: string,
      changed: Record<string, string | undefined> = {},
    ) =>
      token({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        ...changed,
      }),
  };
}
export type FakeAssistant = ReturnType<typeof fakeAssistant>;
