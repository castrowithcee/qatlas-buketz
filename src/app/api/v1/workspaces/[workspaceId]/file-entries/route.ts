import {
  FILE_ENTRY_CORE_FIELDS,
  fileEntryCursorSchema,
  fileEntryListQuerySchema,
} from "@/lib/api/endpoints/dateiablage";
import { workspaceParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listFileEntries } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { workspaceId } = parseInput(
      workspaceParamsSchema,
      params,
      "parameter",
    );
    const query = parseQuery(fileEntryListQuerySchema, new URL(request.url));
    const page = await listFileEntries(auth.actor, workspaceId, {
      placeIds: query.place,
      folderId: query.folder,
      kind: query.kind,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, fileEntryCursorSchema)
        : null,
    });
    if (!page) throw errors.notFound();
    const fields = selectFields(query.fields, FILE_ENTRY_CORE_FIELDS);
    return listResponse(
      request,
      page.items.map((entry) => project(entry, fields)),
      page.next ? encodeCursor(page.next) : null,
    );
  },
);
