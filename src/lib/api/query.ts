import { encode } from "@toon-format/toon";
import { z } from "zod";
import { errors } from "./errors";
import { parseInput } from "./input";

/**
 * Building blocks of every list endpoint: limit, opaque cursor, field projection and format. The zod
 * schemas built here validate the request and are also what /api/v1/openapi.json describes.
 */

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
const MAX_CURSOR_LENGTH = 1024;

export const limitParam = z.coerce
  .number()
  .int()
  .min(1)
  .max(MAX_LIMIT)
  .default(DEFAULT_LIMIT)
  .meta({
    description: `Entries per page, 1 to ${MAX_LIMIT}. Default ${DEFAULT_LIMIT}.`,
  });

export const cursorParam = z
  .string()
  .min(1)
  .max(MAX_CURSOR_LENGTH)
  .optional()
  .meta({
    description:
      "Opaque value of nextCursor from the previous page. Do not build or change it.",
  });

/** The fields parameter for a list whose entries have these fields; core ones come without it. */
export function fieldsParam(
  allowed: readonly string[],
  core: readonly string[],
) {
  return z
    .string()
    .superRefine((value, ctx) => {
      const unknown = value.split(",").find((name) => !allowed.includes(name));
      if (unknown !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown field '${unknown.slice(0, 50)}'. Allowed: ${allowed.join(", ")}.`,
        });
      }
    })
    .optional()
    .meta({
      description: `Comma separated list of fields to return. Allowed: ${allowed.join(", ")}. Default: ${core.join(", ")}.`,
    });
}

export const TOON_MEDIA_TYPE = "text/toon";

export const formatParam = z
  .enum(["json", "toon"])
  .optional()
  .meta({
    description: `Format of a successful answer, overrides the Accept header. toon (also with Accept: ${TOON_MEDIA_TYPE}) carries the same data in fewer characters. Default: json. Errors are always JSON.`,
  });

/** JSON in the query string, where values keep their types. To be piped into a schema. */
export const jsonParam = z.string().transform((text, ctx) => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    ctx.addIssue({ code: "custom", message: "Expected a JSON object." });
    return z.NEVER;
  }
});

/** The query parameters every list accepts; a list with filters extends the schema. */
export function listQuery(allowed: readonly string[], core: readonly string[]) {
  return z.strictObject({
    limit: limitParam,
    cursor: cursorParam,
    fields: fieldsParam(allowed, core),
    format: formatParam,
  });
}

/** The requested fields (already validated by fieldsParam), or the core fields. */
export function selectFields(
  requested: string | undefined,
  core: readonly string[],
): string[] {
  return requested === undefined
    ? [...core]
    : [...new Set(requested.split(","))];
}

export function project<T extends Record<string, unknown>>(
  row: T,
  fields: readonly string[],
): Partial<T> {
  const result: Partial<T> = {};
  for (const field of fields) {
    if (field in row) result[field as keyof T] = row[field as keyof T];
  }
  return result;
}

/** Validates the query string against the schema; a failure is a 400 naming the parameter. */
export function parseQuery<S extends z.ZodType>(
  schema: S,
  url: URL,
): z.output<S> {
  const input: Record<string, string> = {};
  for (const [key, value] of url.searchParams) {
    if (Object.hasOwn(input, key)) {
      throw errors.invalidRequest(
        `Parameter '${key}' was sent more than once.`,
        key,
      );
    }
    input[key] = value;
  }
  return parseInput(schema, input, "parameter");
}

export function encodeCursor(payload: object): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/** PostgreSQL takes no NUL in text. */
function refuseNul(_key: string, value: unknown) {
  if (typeof value === "string" && value.includes("\0"))
    throw new TypeError("NUL in a cursor");
  return value;
}

/**
 * The cursor carries the sort key of the last entry (keyset paging), so pages neither skip nor
 * repeat entries while others are added or removed. It is opaque to clients.
 */
export function decodeCursor<S extends z.ZodType>(
  cursor: string,
  schema: S,
  parameter = "cursor",
): z.output<S> {
  try {
    const parsed = schema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"), refuseNul),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the same error as a well-formed but foreign cursor.
  }
  throw invalidCursor(parameter);
}

export const invalidCursor = (parameter = "cursor") =>
  errors.invalidRequest(
    "The cursor is not valid.",
    parameter,
    `Request the start again without '${parameter}'.`,
  );

/** Cursor of a list in the order of a numeric position (src/lib/db/position.ts). */
export const positionCursorSchema = z.object({
  position: z.string().regex(/^-?\d{1,400}(\.\d{1,400})?$/),
  id: z.uuid(),
});

/** The quality the Accept header gives to exactly this media type, 0 when it does not name it. */
function acceptQuality(accept: string, mediaType: string): number {
  for (const entry of accept.toLowerCase().split(",")) {
    const [type, ...parameters] = entry.split(";").map((part) => part.trim());
    if (type !== mediaType) continue;
    const q = parameters.find((parameter) => parameter.startsWith("q="));
    return q === undefined ? 1 : Number(q.slice(2)) || 0;
  }
  return 0;
}

/** Whether the request asks for this format instead of JSON: with format, otherwise with Accept. */
export function wantsFormat(
  request: Request,
  name: string,
  mediaType: string,
): boolean {
  const format = new URL(request.url).searchParams.get("format");
  if (format !== null) return format === name;
  const accept = request.headers.get("accept") ?? "";
  const quality = acceptQuality(accept, mediaType);
  return quality > 0 && quality >= acceptQuality(accept, "application/json");
}

/** The answer of a list in the format the request asks for, JSON unless it names TOON. */
export function listResponse(
  request: Request,
  data: unknown[],
  nextCursor: string | null,
  more: Record<string, unknown> = {},
): Response {
  return formattedResponse(request, { data, nextCursor, ...more });
}

/** The same for an answer that offers formatParam, with a form of its own for TOON where toToon gives one. */
export function formattedResponse(
  request: Request,
  body: Record<string, unknown>,
  toToon: (body: Record<string, unknown>) => unknown = (same) => same,
): Response {
  if (!wantsFormat(request, "toon", TOON_MEDIA_TYPE))
    return Response.json(body);
  return new Response(encode(toToon(body)), {
    headers: { "Content-Type": `${TOON_MEDIA_TYPE}; charset=utf-8` },
  });
}
