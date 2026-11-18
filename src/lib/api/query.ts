import { z } from "zod";
import { errors } from "./errors";

/**
 * Building blocks of every list endpoint: limit, opaque cursor and field projection. The zod
 * schemas built here validate the request and are also what /api/v1/openapi.json describes.
 */

export const DEFAULT_LIMIT = 25;
export const MAX_LIMIT = 100;
const MAX_CURSOR_LENGTH = 512;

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
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  if (issue.code === "unrecognized_keys") {
    const key = issue.keys[0]!;
    throw errors.invalidRequest(
      `Unknown parameter '${key.slice(0, 50)}'.`,
      key.slice(0, 50),
    );
  }
  const field = issue.path.join(".");
  throw errors.invalidRequest(`Invalid '${field}': ${issue.message}`, field);
}

export function encodeCursor(payload: object): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

/**
 * The cursor carries the sort key of the last entry (keyset paging), so pages neither skip nor
 * repeat entries while others are added or removed. It is opaque to clients.
 */
export function decodeCursor<S extends z.ZodType>(
  cursor: string,
  schema: S,
): z.output<S> {
  try {
    const parsed = schema.safeParse(
      JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // Falls through to the same error as a well-formed but foreign cursor.
  }
  throw errors.invalidRequest(
    "The cursor is not valid.",
    "cursor",
    "Request the first page again without 'cursor'.",
  );
}

export function listResponse(
  data: unknown[],
  nextCursor: string | null,
): Response {
  return Response.json({ data, nextCursor });
}
