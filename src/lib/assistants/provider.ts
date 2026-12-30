import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { APIError } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import type { HookContext } from "@/lib/auth/attempts";
import {
  CONNECT_ASSISTANT_PATH,
  MCP_PATH,
  SIGN_IN_PATH,
} from "@/lib/auth/routes";
import { query } from "@/lib/db";
import { assistantOf } from "./catalog";
import { fetchDocument } from "./fetch";
import { CLIENT_TABLES, KEY_TABLE } from "./schema";
import { liveConnection } from "./live";

/**
 * Qatlas One as the server where assistants sign in (OAuth 2.1), made of the plugins of Better Auth. Its part is the
 * protocol: documents and keys of the assistants, codes, and access that is renewed. What a connection is and may do is
 * a token of the person, see index.ts, and every access names the one connection it is for.
 */

/** Every call asks the database as well, so this decides only how often an assistant renews its access. */
const ACCESS_SECONDS = 60 * 60;
/** Beyond the time without use after which app.use_assistant_connection refuses, so that this alone decides. */
const REFRESH_SECONDS = 91 * 24 * 60 * 60;
/** From the request of the assistant to the consent, with the sign-in and its second factor between them. */
const REQUEST_SECONDS = 60 * 60;
/** For what fails for the moment, such as the server of the assistant. */
const STALE_SECONDS = 24 * 60 * 60;

/** Says nothing about what an assistant may do: the person chooses that. */
export const SCOPE = "mcp";
/** Without it there would be no access that can be renewed. */
const SCOPES = [SCOPE, "offline_access"];
/** Of the access: the id of the connection. */
export const CONNECTION_CLAIM = "connection";

/** What the way to a connection needs. Everything else that the plugins bring along is closed to requests. */
export const OPEN_ENDPOINTS = ["/jwks", "/oauth2/authorize", "/oauth2/token"];

export type AssistantServer = {
  /** Who signs. */
  issuer: string;
  /** What the access is for, exactly. */
  resource: string;
};

const LOOPBACK = /^(?:localhost|.+\.localhost|127(?:\.\d+){3}|\[::1\])$/;

/** Null for an instance without TLS: nobody may send what gives access over the open network. */
export function assistantServer({
  protocol,
  hostname,
  origin,
}: URL): AssistantServer | null {
  return protocol === "https:" || LOOPBACK.test(hostname)
    ? { issuer: origin, resource: origin + MCP_PATH }
    : null;
}

/** The connection that the consent of this moment is for. Only `consentTo` sets it. */
const consented = new AsyncLocalStorage<string>();

/** Runs the consent of Better Auth for a connection that was made for it. */
export const consentTo = <T>(connectionId: string, run: () => T): T =>
  consented.run(connectionId, run);

export const assistantPlugins = ({ issuer, resource }: AssistantServer) => [
  jwt({
    // Otherwise every look at a session would sign one.
    disableSettingJwtHeader: true,
    jwt: { issuer, audience: resource },
    schema: KEY_TABLE,
  }),
  mcp({
    resource,
    loginPage: SIGN_IN_PATH,
    consentPage: CONNECT_ASSISTANT_PATH,
    scopes: SCOPES,
    grantTypes: ["authorization_code", "refresh_token"],
    advertisedMetadata: {
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    },
    accessTokenExpiresIn: ACCESS_SECONDS,
    refreshTokenExpiresIn: REFRESH_SECONDS,
    signedQueryExpiresIn: REQUEST_SECONDS,
    postLogin: {
      page: CONNECT_ASSISTANT_PATH,
      shouldRedirect: () => false,
      // Better Auth hands out a code for a consent with this reference. Outside of consentTo there is none, so
      // neither an earlier consent nor one past src/lib/assistants ever counts.
      consentReferenceId: () => consented.getStore() ?? randomUUID(),
    },
    // Asked before any access is handed out, for a code and for every renewal.
    customAccessTokenClaims: async ({ user, referenceId }) => {
      const connection =
        user && referenceId && (await liveConnection(referenceId, user.id));
      if (!connection) {
        throw new APIError("BAD_REQUEST", {
          error: "invalid_grant",
          error_description: "The connection has ended",
        });
      }
      return { [CONNECTION_CLAIM]: referenceId };
    },
    schema: CLIENT_TABLES,
  }),
  cimd({
    fetchClientMetadataResource: fetchDocument,
    isMetadataDocumentUrlAllowed: (url) => assistantOf(url) !== null,
    metadataProfile: "mcp-2026-07-28",
    metadataStaleIfError: STALE_SECONDS,
  }),
];

type Plugins = ReturnType<typeof assistantPlugins>;

/** The paths of the plugins that no request reaches. */
export const closedEndpoints = (plugins: Plugins): Set<string> =>
  new Set(
    plugins
      .flatMap((plugin) =>
        "endpoints" in plugin ? Object.values(plugin.endpoints) : [],
      )
      .map(({ path }) => path)
      .filter((path) => path && !OPEN_ENDPOINTS.includes(path)),
  );

/** As Better Auth stores it. */
const hashOf = (secret: unknown) =>
  typeof secret === "string"
    ? createHash("sha256").update(secret).digest("base64url")
    : null;

/**
 * Before Better Auth handles a request. It gets each request of an assistant in the one form there is here, and nothing
 * for what is closed.
 */
export async function prepareAssistantRequest(
  ctx: HookContext,
  { resource }: AssistantServer,
  closed: Set<string>,
): Promise<{ context: Partial<HookContext> } | undefined> {
  // A call of the app itself.
  if (!ctx.request) return undefined;
  // By the endpoint that would answer, however its path was written.
  if (closed.has(ctx.path)) throw new APIError("NOT_FOUND");
  const body = (ctx.body ?? {}) as Record<string, unknown>;
  // It would take a request of an assistant further. Only src/lib/assistants does that.
  if (body.oauth_query !== undefined) throw new APIError("BAD_REQUEST");
  if (ctx.path === "/oauth2/authorize") {
    const isSent = ctx.request.method === "POST";
    const asked = isSent ? body : ((ctx.query ?? {}) as typeof body);
    if (!assistantOf(asked.client_id)) {
      throw ctx.redirect(`${CONNECT_ASSISTANT_PATH}?error=unknown_assistant`);
    }
    const request = {
      ...asked,
      resource: asked.resource ?? resource,
      scope: SCOPES.join(" "),
      // Every time anew.
      prompt: "consent",
    };
    return { context: isSent ? { body: request } : { query: request } };
  }
  if (ctx.path === "/oauth2/token") {
    // Whatever comes a second time was taken from somebody. Better Auth would end all access of the assistant and the
    // person instead, also that of other connections, which the policies of the tables do not let it do.
    await query("SELECT app.end_reused_connection($1, $2)", [
      hashOf(body.refresh_token),
      hashOf(body.code),
    ]);
  }
  return undefined;
}
