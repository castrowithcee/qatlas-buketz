import { baseEntryFileRefusal } from "@/app/api/v1/bases/answer";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import {
  baseEntryAttachmentSchema,
  baseEntryFileCursorSchema,
  baseEntryFileListQuerySchema,
} from "@/lib/api/endpoints/base-entry-files";
import { FILE_CORE_FIELDS } from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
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
import { attachEntryFile, listEntryFiles } from "@/lib/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    const query = parseQuery(
      baseEntryFileListQuerySchema,
      new URL(request.url),
    );
    const page = await listEntryFiles(auth.actor, ref, {
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, baseEntryFileCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, FILE_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((file) => project(file, fields)),
      page.next && encodeCursor(page.next),
      { hidden: page.hidden, unavailable: page.unavailable },
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const ref = parseInput(baseEntryParamsSchema, params, "parameter");
    const { file } = await parseBody(baseEntryAttachmentSchema, request);
    const result = await attachEntryFile(auth.actor, ref, file);
    if (result.status !== "attached") throw baseEntryFileRefusal(result);
    return Response.json(result.file, { status: result.added ? 201 : 200 });
  },
);
