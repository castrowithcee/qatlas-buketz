import type { z } from "zod";
import { errors } from "./errors";
import { messageOf } from "./input-message";

/** Validates input against the schema; a failure is a 400 naming the parameter or field. */
export function parseInput<S extends z.ZodType>(
  schema: S,
  input: unknown,
  kind: "parameter" | "field",
): z.output<S> {
  const parsed = schema.safeParse(input, { reportInput: true });
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  if (issue.code === "unrecognized_keys") {
    const key = [...issue.path, issue.keys[0]!].join(".").slice(0, 50);
    throw errors.invalidRequest(`Unknown ${kind} '${key}'.`, key);
  }
  const field = issue.path.join(".");
  const message = messageOf(schema, issue);
  throw field
    ? errors.invalidRequest(`Invalid '${field}': ${message}`, field)
    : errors.invalidRequest(message);
}

/** Validates the JSON body of a write request. */
export async function parseBody<S extends z.ZodType>(
  schema: S,
  request: Request,
): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    throw errors.invalidRequest("The body is not valid JSON.");
  }
  return parseInput(schema, body, "field");
}

/**
 * The version a change is based on: 'version' in the body or the If-Match header, one of them is
 * required. The content of a page calls it 'revision'.
 */
export function requestedVersion(
  request: Request,
  bodyVersion?: number,
  field: "version" | "revision" = "version",
): number {
  const header = request.headers.get("if-match");
  if (header === null) {
    if (bodyVersion !== undefined) return bodyVersion;
    throw errors.invalidRequest(
      `The ${field} this change is based on is missing.`,
      field,
      `Read the resource and send its ${field} as '${field}' or If-Match.`,
    );
  }
  const match = /^(?:"(\d{1,9})"|(\d{1,9}))$/.exec(header.trim());
  if (!match) {
    throw errors.invalidRequest(
      "If-Match must hold one version number.",
      "If-Match",
    );
  }
  const version = Number(match[1] ?? match[2]);
  if (bodyVersion !== undefined && bodyVersion !== version) {
    throw errors.invalidRequest(
      `'${field}' and If-Match name different ${field}s.`,
      field,
    );
  }
  return version;
}
