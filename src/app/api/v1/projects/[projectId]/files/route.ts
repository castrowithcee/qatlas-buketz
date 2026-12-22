import { answerUpload } from "@/app/api/v1/files/upload";
import {
  FILE_CORE_FIELDS,
  fileCreationQuerySchema,
  fileCursorSchema,
  fileListQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { listFilesPage, type FileField } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const query = parseQuery(fileListQuerySchema, new URL(request.url));
    const page = await listFilesPage(auth.actor, projectId, {
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, fileCursorSchema) : null,
      fields: selectFields(query.fields, FILE_CORE_FIELDS) as FileField[],
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items,
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const { projectId } = parseInput(
        projectParamsSchema,
        context.params,
        "parameter",
      );
      const url = new URL(context.request.url);
      return { projectId, ...parseQuery(fileCreationQuerySchema, url) };
    }),
);
