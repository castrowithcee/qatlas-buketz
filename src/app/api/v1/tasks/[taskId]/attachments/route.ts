import { taskParamsSchema } from "@/lib/api/endpoints/aufgaben";
import {
  ATTACHMENT_CORE_FIELDS,
  attachmentCreationSchema,
  attachmentListQuerySchema,
  fileCursorSchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { attachFile, listAttachmentsPage } from "@/lib/files";
import type { AttachmentField } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const query = parseQuery(attachmentListQuerySchema, new URL(request.url));
    const page = await listAttachmentsPage(auth.actor, taskId, {
      limit: query.limit,
      after: query.cursor ? decodeCursor(query.cursor, fileCursorSchema) : null,
      fields: selectFields(
        query.fields,
        ATTACHMENT_CORE_FIELDS,
      ) as AttachmentField[],
    });
    if (!page) throw errors.notFound();
    return listResponse(
      request,
      page.items,
      page.next ? encodeCursor(page.next) : null,
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { taskId } = parseInput(taskParamsSchema, params, "parameter");
    const { file } = await parseBody(attachmentCreationSchema, request);
    const result = await attachFile(auth.actor, taskId, file);
    switch (result.status) {
      case "attached":
        return Response.json(result.attachment, {
          status: result.added ? 201 : 200,
        });
      case "not_found":
        throw errors.notFound();
      case "file_not_found":
        throw errors.notFound("There is no such file.");
      case "forbidden":
        throw errors.forbidden("The account may not edit in this project.");
      case "file_elsewhere":
        throw errors.invalidRequest(
          "The file must lie in a project of the task.",
          "file",
        );
    }
  },
);
