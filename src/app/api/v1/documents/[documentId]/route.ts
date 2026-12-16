import {
  DOCUMENT_FIELDS,
  MARKDOWN_MEDIA_TYPE,
  documentChangeSchema,
  documentParamsSchema,
  documentQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, selectFields, wantsFormat } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwDocumentRefusal } from "@/app/api/v1/documents/refusal";
import {
  changeDocument,
  getDocument,
  toMarkdown,
  type Document,
  type DocumentField,
} from "@/lib/documents";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { documentId } = parseInput(
      documentParamsSchema,
      params,
      "parameter",
    );
    const { fields } = parseQuery(documentQuerySchema, new URL(request.url));
    const markdown = wantsFormat(request, "markdown", MARKDOWN_MEDIA_TYPE);
    const document = await getDocument(
      auth.actor,
      documentId,
      markdown
        ? ["title", "content", "version"]
        : (selectFields(fields, DOCUMENT_FIELDS) as DocumentField[]),
    );
    if (!document) throw errors.notFound();
    if (!markdown) return Response.json(document);
    return new Response(toMarkdown(document as Document), {
      headers: {
        "Content-Type": `${MARKDOWN_MEDIA_TYPE}; charset=utf-8`,
        ETag: `"${document.version}"`,
        // A browser must not guess HTML from content that others wrote.
        "X-Content-Type-Options": "nosniff",
      },
    });
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { documentId } = parseInput(
      documentParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      documentChangeSchema,
      request,
    );
    const result = await changeDocument(auth.actor, documentId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.document);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwDocumentRefusal(result);
    }
  },
);
