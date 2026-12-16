import { z } from "zod";
import { API_RATE_LIMIT, endpoints, errorSchema } from "./endpoints";
import { DEFAULT_LIMIT, MAX_LIMIT } from "./query";

type Json = Record<string, unknown>;

function jsonSchema(
  schema: z.ZodType,
  io: "input" | "output" = "output",
): Json {
  const result = z.toJSONSchema(schema, { io }) as Json;
  delete result.$schema;
  return result;
}

function parameters(query: z.ZodObject): Json[] {
  return Object.entries(query.shape).map(([name, field]) => {
    const schema = jsonSchema(field as z.ZodType, "input");
    const { description, ...rest } = schema;
    return {
      name,
      in: "query",
      required: !(field as z.ZodType).safeParse(undefined).success,
      ...(description ? { description } : {}),
      schema: rest,
    };
  });
}

const errorResponse = (description: string): Json => ({
  description,
  content: {
    "application/json": { schema: { $ref: "#/components/schemas/Error" } },
  },
});

/** The OpenAPI 3.1 document, built from the same schemas the handlers validate with. */
export function buildOpenApiDocument(): Json {
  const paths: Json = {};
  for (const endpoint of Object.values(endpoints)) {
    paths[endpoint.path] = {
      get: {
        summary: endpoint.summary,
        description: endpoint.description,
        ...(endpoint.query ? { parameters: parameters(endpoint.query) } : {}),
        responses: {
          "200": {
            description: "Success",
            content: {
              "application/json": { schema: jsonSchema(endpoint.response) },
            },
          },
          "400": { $ref: "#/components/responses/BadRequest" },
          "401": { $ref: "#/components/responses/Unauthenticated" },
          "403": { $ref: "#/components/responses/Forbidden" },
          "404": { $ref: "#/components/responses/NotFound" },
          "429": { $ref: "#/components/responses/RateLimited" },
        },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Buketz API",
      version: "1.0.0",
      description: [
        "Versioned REST API. The path prefix /api/v1 stays stable for this contract.",
        "Authenticate with 'Authorization: Bearer <token>' (token created by a person under /konto/tokens) or with the session cookie. A Bearer header decides alone, the cookie is then ignored. A token acts with the rights of its account and no more; managing tokens, accounts, memberships and roles is not possible with a token. A token may be restricted to workspaces, to single projects and to reading: anything outside behaves as if it did not exist, and a write with a read-only token answers 403 token_read_only. GET /api/v1/me shows the restriction.",
        `Limit: ${API_RATE_LIMIT.max} requests per ${API_RATE_LIMIT.window} seconds per token (per account for cookie calls). Beyond it the API answers 429 with a Retry-After header in seconds.`,
        `Lists: limit (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT}), cursor (opaque, from nextCursor) and fields (comma separated, core fields without it).`,
        "Every error has the shape of the Error schema. Every response carries Cache-Control: no-store.",
      ].join("\n\n"),
    },
    servers: [{ url: "/" }],
    security: [{ bearerAuth: [] }, { sessionCookie: [] }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "buketz.session_token",
        },
      },
      schemas: { Error: jsonSchema(errorSchema) },
      responses: {
        BadRequest: errorResponse(
          "Invalid request, 'field' names the parameter (code invalid_request).",
        ),
        Unauthenticated: errorResponse(
          "Missing, unknown or revoked token, or no session (code unauthenticated).",
        ),
        Forbidden: errorResponse(
          "Not allowed (codes forbidden, token_not_allowed, token_read_only, origin_mismatch).",
        ),
        NotFound: errorResponse(
          "No such endpoint or resource (code not_found).",
        ),
        RateLimited: {
          ...errorResponse("Too many requests (code rate_limited)."),
          headers: {
            "Retry-After": {
              description: "Seconds to wait.",
              schema: { type: "integer", minimum: 1 },
            },
          },
        },
      },
    },
  };
}
