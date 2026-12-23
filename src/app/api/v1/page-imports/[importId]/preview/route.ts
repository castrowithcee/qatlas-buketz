import {
  executed,
  executing,
  notRead,
} from "@/app/api/v1/page-imports/refusals";
import {
  PAGE_PREVIEW_CORE_FIELDS,
  pageImportNumberSchema,
  pageImportParamsSchema,
  pagePreviewListQuerySchema,
} from "@/lib/api/endpoints/seitenimport";
import { errors } from "@/lib/api/errors";
import { parseInput, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  listPagePreview,
  requestPagePreview,
  type PagePreviewField,
} from "@/lib/import/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      pageImportParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields, kind, outcome, finding } = parseQuery(
      pagePreviewListQuerySchema,
      new URL(request.url),
    );
    const page = await listPagePreview(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, pageImportNumberSchema).number
        : null,
      kind,
      outcome,
      finding,
      fields: selectFields(
        fields,
        PAGE_PREVIEW_CORE_FIELDS,
      ) as PagePreviewField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "There is no complete preview for the current mapping.",
          undefined,
          "Read the status of the import. Wait while it is previewing, otherwise request the preview with POST.",
        );
    }
    return listResponse(
      request,
      page.items,
      page.next === null ? null : encodeCursor({ number: page.next }),
      { version: page.version },
    );
  },
);

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      pageImportParamsSchema,
      params,
      "parameter",
    );
    const result = await requestPagePreview(
      auth.actor,
      importId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "not_read":
        throw notRead();
      case "executing":
        throw executing();
      case "executed":
        throw executed();
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
