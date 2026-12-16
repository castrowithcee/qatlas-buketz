import {
  DOCUMENT_CORE_FIELDS,
  documentCreationSchema,
  documentCursorSchema,
  documentListQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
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
import { throwDocumentRefusal } from "@/app/api/v1/documents/refusal";
import {
  createDocument,
  listDocumentsPage,
  type DocumentSummary,
} from "@/lib/documents";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const query = parseQuery(documentListQuerySchema, new URL(request.url));
    const page = await listDocumentsPage(auth.actor, projectId, {
      types: query.type,
      limit: query.limit,
      after: query.cursor
        ? decodeCursor(query.cursor, documentCursorSchema)
        : null,
      fields: selectFields(
        query.fields,
        DOCUMENT_CORE_FIELDS,
      ) as (keyof DocumentSummary)[],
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
    const { projectId } = parseInput(projectParamsSchema, params, "parameter");
    const body = await parseBody(documentCreationSchema, request);
    const result = await createDocument(auth.actor, projectId, body);
    if (result.status !== "created") return throwDocumentRefusal(result);
    return Response.json(result.document, { status: 201 });
  },
);
