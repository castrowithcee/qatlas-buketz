import { z } from "zod";
import { API_RATE_LIMIT, errorSchema, type Endpoint } from "./contract";
import { endpoints } from "./endpoints";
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

function parameters(object: z.ZodObject, location: "path" | "query"): Json[] {
  return Object.entries(object.shape).map(([name, field]) => {
    const schema = jsonSchema(field as z.ZodType, "input");
    const { description, ...rest } = schema;
    return {
      name,
      in: location,
      required:
        location === "path" ||
        !(field as z.ZodType).safeParse(undefined).success,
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

const ERROR_RESPONSES = {
  400: "BadRequest",
  401: "Unauthenticated",
  403: "Forbidden",
  404: "NotFound",
  409: "Conflict",
  422: "Unprocessable",
  429: "RateLimited",
} as const;

// Numeric keys always come out in ascending order.
function responses(endpoint: Endpoint): Json {
  const result: Json = {};
  for (const [status, schema] of Object.entries(endpoint.responses)) {
    result[status] = {
      description: "Success",
      ...(schema
        ? { content: { "application/json": { schema: jsonSchema(schema) } } }
        : {}),
    };
  }
  const described = [400, 401, 403, 404, 429, ...(endpoint.errors ?? [])];
  for (const [status, name] of Object.entries(ERROR_RESPONSES)) {
    if (described.includes(Number(status))) {
      result[status] = { $ref: `#/components/responses/${name}` };
    }
  }
  return result;
}

function operation(endpoint: Endpoint): Json {
  const { summary, description, params, query, body } = endpoint;
  return {
    summary,
    description,
    ...(params || query
      ? {
          parameters: [
            ...(params ? parameters(params, "path") : []),
            ...(query ? parameters(query, "query") : []),
          ],
        }
      : {}),
    ...(body
      ? {
          requestBody: {
            required: true,
            content: {
              "application/json": { schema: jsonSchema(body, "input") },
            },
          },
        }
      : {}),
    responses: responses(endpoint),
  };
}

/** The OpenAPI 3.1 document, built from the same schemas the handlers validate with. */
export function buildOpenApiDocument(
  described: readonly Endpoint[] = endpoints,
): Json {
  const paths: Record<string, Json> = {};
  for (const endpoint of described) {
    (paths[endpoint.path] ??= {})[endpoint.method.toLowerCase()] =
      operation(endpoint);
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
        Conflict: errorResponse(
          "The current state does not allow this (code conflict).",
        ),
        Unprocessable: errorResponse(
          "Well-formed, but not processable as sent. The code names the reason.",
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
