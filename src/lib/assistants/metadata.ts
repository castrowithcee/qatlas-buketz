import { MCP_PATH, PROTECTED_RESOURCE_PATH } from "@/lib/auth/routes";
import { assistantApi } from "./api";
import { SCOPE } from "./provider";

/** Of all that Better Auth can do only what is open here. */
const TOLD = [
  "issuer",
  "authorization_endpoint",
  "token_endpoint",
  "jwks_uri",
  "scopes_supported",
  "response_types_supported",
  "response_modes_supported",
  "grant_types_supported",
  "token_endpoint_auth_methods_supported",
  "token_endpoint_auth_signing_alg_values_supported",
  "code_challenge_methods_supported",
  "authorization_response_iss_parameter_supported",
  "client_id_metadata_document_supported",
];

const HEADERS = { "Cache-Control": "public, max-age=60" };
const nothingHere = () =>
  Response.json(
    { error: "not_found" },
    { status: 404, headers: { "Cache-Control": "no-store" } },
  );

/** Where to sign in for MCP_PATH (RFC 9728). */
export function describeResource(): Response {
  const server = assistantApi();
  if (!server) return nothingHere();
  return Response.json(
    {
      resource: server.resource,
      resource_name: "Qatlas One",
      authorization_servers: [server.issuer],
      bearer_methods_supported: ["header"],
      scopes_supported: [SCOPE],
    },
    { headers: HEADERS },
  );
}

/** The WWW-Authenticate of a 401 at MCP_PATH, which makes an assistant sign in (RFC 9728). */
export function challenge(isRefused: boolean): string {
  const server = assistantApi();
  if (!server) return "Bearer";
  const where = server.issuer + PROTECTED_RESOURCE_PATH + MCP_PATH;
  const error = isRefused ? ', error="invalid_token"' : "";
  return `Bearer resource_metadata="${where}"${error}`;
}

/** How to sign in (RFC 8414). */
export async function describeSignIn(): Promise<Response> {
  const server = assistantApi();
  if (!server) return nothingHere();
  const all = await server.api.getOAuthServerConfig();
  return Response.json(Object.fromEntries(TOLD.map((key) => [key, all[key]])), {
    headers: HEADERS,
  });
}
