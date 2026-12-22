import { z } from "zod";
import {
  IMPORT_CORE_FIELDS,
  importCursorSchema,
  importListQuerySchema,
} from "@/lib/api/endpoints/uebernahme";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { ApiError, errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  createImport,
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  importFormatSchema,
  listImportsPage,
  type TaskImportFile,
} from "@/lib/import";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const { limit, cursor, fields } = parseQuery(
      importListQuerySchema,
      new URL(request.url),
    );
    const page = await listImportsPage(auth.actor, projectId, {
      limit,
      after: cursor ? decodeCursor(cursor, importCursorSchema) : null,
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
    }
    const selected = selectFields(fields, IMPORT_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((item) => project(item, selected)),
      page.next && encodeCursor(page.next),
    );
  },
);

async function parseImport(request: Request): Promise<TaskImportFile> {
  const { byteLength } = await request.clone().arrayBuffer();
  if (byteLength > IMPORT_MAX_BYTES) {
    throw errors.tooLarge(
      `The body is larger than ${IMPORT_MAX_BYTES} bytes.`,
      "body",
      "Split the tasks into several imports and send each with a new Idempotency-Key.",
    );
  }
  const body = await parseBody(z.unknown(), request);
  // First, because everything else may look different in another version.
  const { formatVersion } = parseInput(
    z.looseObject({ formatVersion: z.int() }),
    body,
    "field",
  );
  if (formatVersion !== IMPORT_FORMAT_VERSION) {
    throw new ApiError({
      status: 422,
      code: "unsupported_format_version",
      message: "This version of the import format is not supported.",
      field: "formatVersion",
      next: `Send the tasks in format version ${IMPORT_FORMAT_VERSION} as described in /api/v1/openapi.json.`,
    });
  }
  return parseInput(importFormatSchema, body, "field");
}

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const file = await parseImport(request);
    const result = await createImport(auth.actor, projectId, file);
    switch (result.status) {
      case "created":
        return Response.json(result.import, { status: 201 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
    }
  },
);
