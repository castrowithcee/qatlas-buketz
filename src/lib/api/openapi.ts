import { z } from "zod";
import { TOKEN_RIGHT_SWITCHES } from "@/lib/tokens/levels";
import {
  ACCOUNT_FACTOR,
  DEFAULT_LIMIT_VALUES as LIMITS,
} from "@/lib/rate-limit/values";
import { errorSchema, type Endpoint } from "./contract";
import { endpoints } from "./endpoints";
import { OPERATION_HEADER } from "./operation-key";
import { takesShortId } from "./task-ids";
import {
  DEFAULT_LIMIT,
  MAX_LIMIT,
  TOON_MEDIA_TYPE,
  formatParam,
} from "./query";

type Json = Record<string, unknown>;

function jsonSchema(
  schema: z.ZodType,
  io: "input" | "output" = "output",
): Json {
  const result = z.toJSONSchema(schema, {
    io,
    override: ({ zodSchema, jsonSchema }) => {
      if (io !== "input" || !takesShortId(zodSchema as unknown as z.ZodType))
        return;
      delete jsonSchema.format;
      delete jsonSchema.pattern;
    },
  }) as Json;
  delete result.$schema;
  return result;
}

function parameters(object: z.ZodObject, location: "path" | "query"): Json[] {
  return Object.entries(object.shape).map(([name, field]) => {
    const schema = jsonSchema(field as z.ZodType, "input");
    const { description, deprecated, ...rest } = schema;
    return {
      name,
      in: location,
      required:
        location === "path" ||
        !(field as z.ZodType).safeParse(undefined).success,
      ...(description ? { description } : {}),
      ...(deprecated ? { deprecated } : {}),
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
  410: "Gone",
  413: "TooLarge",
  422: "Unprocessable",
  429: "RateLimited",
  503: "Unavailable",
  507: "InsufficientStorage",
} as const;

const IDEMPOTENCY_PARAMETER: Json = {
  name: "Idempotency-Key",
  in: "header",
  required: true,
  description:
    "Unique per intended change, the same when the request is repeated.",
  schema: { type: "string", minLength: 1, maxLength: 200 },
};
const OPERATION_PARAMETER: Json = {
  name: OPERATION_HEADER,
  in: "header",
  required: false,
  description:
    "A key of your own that joins this request with others of the same account and token to one operation in the history of a base, so that they are shown and can be taken back together. Without it the request is an operation of its own, whatever it holds. Unlike the Idempotency-Key it is the same for all of them.",
  schema: { type: "string", minLength: 1, maxLength: 200 },
};
const ifMatchParameter = (field: "version" | "revision"): Json => ({
  name: "If-Match",
  in: "header",
  required: false,
  description: `The ${field} this change is based on, instead of '${field}' in the body.`,
  schema: { type: "string" },
});

const IF_NONE_MATCH_PARAMETER: Json = {
  name: "If-None-Match",
  in: "header",
  required: false,
  description:
    "The ETag of an earlier answer to the same request. While that is still the answer, the API sends 304 without a body.",
  schema: { type: "string" },
};

// OpenAPI 3.1 describes raw bytes by a media type without a schema.
const BINARY_CONTENT: Json = { "application/octet-stream": {} };

// OpenAPI 3.1 cannot describe single events, the description of the endpoint does.
const EVENTS_CONTENT: Json = { "text/event-stream": {} };

const MARKDOWN_CONTENT: Json = {
  "text/markdown": { schema: { type: "string" } },
};

const PAGE_CONTENT: Json = {
  ...MARKDOWN_CONTENT,
  "text/html": { schema: { type: "string" } },
  "application/json": {
    schema: {
      type: "object",
      description: "The blocks in the JSON shape of ProseMirror.",
    },
  },
};

const SVG_CONTENT: Json = {
  "image/svg+xml": { schema: { type: "string" } },
};

const TOON_CONTENT: Json = {
  [TOON_MEDIA_TYPE]: {
    schema: {
      type: "string",
      description: "The data of the application/json answer, encoded as TOON.",
    },
  },
};

// Numeric keys always come out in ascending order.
function responses(endpoint: Endpoint): Json {
  const result: Json = {};
  const toon = endpoint.query?.shape.format === formatParam;
  for (const [status, schema] of Object.entries(endpoint.responses)) {
    result[status] = {
      description: "Success",
      ...(schema
        ? {
            content:
              schema === "binary"
                ? BINARY_CONTENT
                : schema === "events"
                  ? EVENTS_CONTENT
                  : schema === "page"
                    ? PAGE_CONTENT
                    : schema === "svg"
                      ? SVG_CONTENT
                      : {
                          "application/json": { schema: jsonSchema(schema) },
                          ...(toon ? TOON_CONTENT : {}),
                        },
          }
        : {}),
    };
  }
  if (endpoint.revalidates) {
    result[304] = { description: "Nothing changed, see If-None-Match." };
  }
  const described = [400, 401, 403, 404, 429, ...(endpoint.errors ?? [])];
  if (endpoint.method !== "GET" && !endpoint.storesNothing) described.push(422);
  if (endpoint.versioned) described.push(409);
  for (const [status, name] of Object.entries(ERROR_RESPONSES)) {
    if (described.includes(Number(status))) {
      result[status] = { $ref: `#/components/responses/${name}` };
    }
  }
  return result;
}

function operation(endpoint: Endpoint): Json {
  const { summary, description, params, query, body } = endpoint;
  const all = [
    ...(params ? parameters(params, "path") : []),
    ...(query ? parameters(query, "query") : []),
    ...(endpoint.method === "GET" || endpoint.storesNothing
      ? []
      : [IDEMPOTENCY_PARAMETER]),
    ...(endpoint.revalidates ? [IF_NONE_MATCH_PARAMETER] : []),
    ...(endpoint.operationKey ? [OPERATION_PARAMETER] : []),
    ...(endpoint.versioned
      ? [
          body === "binary"
            ? {
                ...ifMatchParameter("version"),
                required: true,
                description: "The version this change is based on.",
              }
            : ifMatchParameter(
                endpoint.versioned === true ? "version" : endpoint.versioned,
              ),
        ]
      : []),
  ];
  return {
    summary,
    description: [
      description,
      ...(endpoint.batch ? ["Can be part of POST /api/v1/batch."] : []),
      ...(endpoint.right
        ? [
            `A token needs the right "${TOKEN_RIGHT_SWITCHES[endpoint.right]}" (${endpoint.right}), otherwise 403 token_right_missing.`,
          ]
        : []),
      ...(endpoint.limit
        ? [`Counts against the limit "${endpoint.limit}" as well.`]
        : []),
    ].join(" "),
    ...(endpoint.deprecated ? { deprecated: true } : {}),
    ...(all.length > 0 ? { parameters: all } : {}),
    ...(body
      ? {
          requestBody: {
            required: !endpoint.optionalBody,
            content:
              body === "binary"
                ? {
                    ...BINARY_CONTENT,
                    ...(endpoint.jsonFile && {
                      "application/json": {
                        schema: jsonSchema(endpoint.jsonFile, "input"),
                      },
                    }),
                  }
                : {
                    "application/json": { schema: jsonSchema(body, "input") },
                    ...(endpoint.markdownBody ? MARKDOWN_CONTENT : {}),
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
      title: "Qatlas One API",
      version: "1.0.0",
      description: [
        "Versioned REST API. The path prefix /api/v1 stays stable for this contract.",
        "Authenticate with 'Authorization: Bearer <token>' (token created by a person under /konto/tokens) or with the session cookie. A Bearer header decides alone, the cookie is then ignored. A token acts with the rights of its account and no more; managing tokens, accounts, memberships and roles is not possible with a token. A token may have an expiry date: from then on every call answers 401 token_expired, until its account gives it a later one, which leaves the token itself as it is. A token that is unknown or revoked answers 401 unauthenticated. A token may be restricted to workspaces with everything the account sees there, its own personal area included, to single projects, teamspaces, bases and personal areas, and to everything but personal areas. For each of projects, knowledge and bases it has a level (none, read, comment, edit, manage), and it may delete, export and import only if it has that right. For the chat it has a level of its own (none, read, write), none unless a person gave it one, and what it writes there is by its agent. Anything outside its restriction or in an area without access behaves as if it did not exist, a write with a token that changes nothing, or in the chat only reads, answers 403 token_read_only, and a missing right answers 403 token_right_missing, naming the right. GET /api/v1/me shows all of it.",
        `Limits per token, unless the instance or the token sets others: "requests" ${LIMITS.requests} per minute, "changes" ${LIMITS.changes} created, changed or deleted objects per minute, "concurrent" ${LIMITS.concurrent} requests at the same time, "search" ${LIMITS.search} and "exports" ${LIMITS.exports} per minute, which count as requests too. All tokens of an account together get ${ACCOUNT_FACTOR} times as much, calls with the session cookie count on their own. A call with a token for which only "concurrent" is used up first waits up to 10 seconds for a free place. A limit may be used up at once and then fills up again steadily, there is none per hour or day.`,
        'Every response to an authenticated call names the limits it counts against, the tighter one of token and account: RateLimit-Policy with q (the limit) and w (seconds), RateLimit with r (what is left) and t (seconds until it is full again), for example RateLimit: "requests";r=599;t=1, "concurrent";r=9. Beyond a limit nothing is counted and the API answers 429 with Retry-After in seconds and error.limit. To write a lot, use POST /api/v1/batch: it counts as one request, its operations count as changes.',
        `Lists: limit (1 to ${MAX_LIMIT}, default ${DEFAULT_LIMIT}), cursor (opaque, from nextCursor) and fields (comma separated, core fields without it). format=toon or Accept: ${TOON_MEDIA_TYPE} returns the same data as TOON (Token-Oriented Object Notation), which is smaller than JSON. Errors stay JSON.`,
        "Writes: every POST, PUT, PATCH and DELETE needs an Idempotency-Key header, except one that says it changes nothing. Repeating the same request with the same key within 24 hours returns the stored answer, refusals included, without executing again. Only a 5xx, a 429, an authentication error or ambiguous_short_id is not stored, repeat those with the same key. The same key with another request answers 422 idempotency_key_reused.",
        "Versions: changeable resources carry an integer version. Changing or deleting one requires the version it is based on, as 'version' in the body or as If-Match. If it is outdated, the API changes nothing and answers 409 version_conflict with currentVersion. The content of a page or board and the description of a task have a revision of their own and join changes instead, and that of an entry of a base has one of its own as well, see their endpoints.",
        "Short ids: a task also has a short id such as WEB-12, the code of a project and a number, which people use. Wherever a request names a task by its id, it can send the short id instead, small letters included, below /api/v1/projects/{projectId} the number alone as well. It counts in the workspace that the path names, without one in all that the account reaches. One that leads to no task the account sees is answered like an unknown id. One that fits several tasks answers 400 ambiguous_short_id with them in matches, repeat the request with the id of one of them. A short id changes with the code of the project and with the projects that the account sees, so store the id.",
        "Batch: POST /api/v1/batch carries several writes at once, each with its own result. The operations that can be part of it say so.",
        "History of bases: writes of entries that belong together can carry the same Operation-Key, then they are one operation in the history of the base. See its endpoints.",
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
          name: "qatlas-one.session_token",
        },
      },
      schemas: { Error: jsonSchema(errorSchema) },
      responses: {
        BadRequest: errorResponse(
          "Invalid request, 'field' names the parameter (codes invalid_request, idempotency_key_required, ambiguous_short_id with matches).",
        ),
        Unauthenticated: errorResponse(
          "Missing, unknown or revoked token, or no session (code unauthenticated), or a token whose expiry date has passed (code token_expired).",
        ),
        Forbidden: errorResponse(
          "Not allowed (codes forbidden, token_not_allowed, token_read_only, token_right_missing, origin_mismatch, group_not_assignable, copy_only, for a page page_restricted, for a base base_restricted).",
        ),
        NotFound: errorResponse(
          "No such endpoint or resource (code not_found).",
        ),
        Conflict: errorResponse(
          "The current state does not allow this (codes conflict, version_conflict with currentVersion, for a page page_locked, for a base base_locked, for its content also revision_expired, block_conflict with blocks and content_would_be_lost with losses, for the content of a board revision_expired and element_conflict with elements, for moving files file_attached with tasks, for the description of a task revision_expired and block_conflict with current, for that of an entry of a base block_conflict with current, for an entry of an app state_conflict with entry).",
        ),
        Gone: errorResponse(
          "The cursor is too old to continue without a gap (code cursor_expired).",
        ),
        TooLarge: errorResponse(
          "The content exceeds its limit (codes too_large, page_too_large, board_too_large).",
        ),
        Unprocessable: errorResponse(
          "Well-formed, but not processable as sent (codes idempotency_key_reused, unsupported_format_version, for the content of a page also too_deep, paragraph_too_complex, too_complex, invalid_content and unknown_placeholder, of a workflow workflow_incomplete with workflowFindings, for that of a board unknown_element, invalid_element, invalid_content, unknown_file and unsupported_image).",
        ),
        Unavailable: {
          ...errorResponse("No capacity at the moment (code unavailable)."),
          headers: {
            "Retry-After": {
              description: "Seconds to wait.",
              schema: { type: "integer", minimum: 1 },
            },
          },
        },
        InsufficientStorage: errorResponse(
          "The workspace has reached the limit of its storage and takes no more contents (code storage_limit_reached). Reading, deleting and bringing back go on. The answer is not stored, so the same request with the same Idempotency-Key works once there is room.",
        ),
        RateLimited: {
          ...errorResponse(
            "Beyond a limit, which error.limit names (code rate_limited).",
          ),
          headers: {
            "Retry-After": {
              description: "Seconds to wait.",
              schema: { type: "integer", minimum: 1 },
            },
            "RateLimit-Policy": {
              description: "The limits of this call, on every response.",
              schema: { type: "string" },
            },
            RateLimit: {
              description: "What is left of them, on every response.",
              schema: { type: "string" },
            },
          },
        },
      },
    },
  };
}
