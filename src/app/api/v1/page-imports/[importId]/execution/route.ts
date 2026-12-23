import { executed } from "@/app/api/v1/page-imports/refusals";
import {
  PAGE_EXECUTION_CORE_FIELDS,
  pageExecutionListQuerySchema,
  pageExecutionSchema,
  pageImportNumberSchema,
  pageImportParamsSchema,
} from "@/lib/api/endpoints/seitenimport";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  selectFields,
} from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  listPageExecution,
  requestPageExecution,
  type PageExecutionField,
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
    const { limit, cursor, fields, kind, result, outcome, finding } =
      parseQuery(pageExecutionListQuerySchema, new URL(request.url));
    const page = await listPageExecution(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, pageImportNumberSchema).number
        : null,
      kind,
      result,
      outcome,
      finding,
      fields: selectFields(
        fields,
        PAGE_EXECUTION_CORE_FIELDS,
      ) as PageExecutionField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "The current preview of the import was not executed.",
          undefined,
          "Read the status of the import. Once it is previewed, execute it with POST.",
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
    const body = await request.clone().text();
    const { version, overwrite } =
      body === ""
        ? { version: undefined, overwrite: undefined }
        : await parseBody(pageExecutionSchema, request);
    const result = await requestPageExecution(
      auth.actor,
      importId,
      requestedVersion(request, version),
      overwrite,
    );
    switch (result.status) {
      case "requested":
        return Response.json(result.import);
      case "not_found":
        throw errors.notFound();
      case "not_previewed":
        throw errors.conflict(
          "There is no complete preview to execute.",
          undefined,
          "Read the status of the import. Wait while it is previewing, otherwise request a preview first.",
        );
      case "executed":
        throw executed();
      case "archived":
        throw errors.conflict(
          "An archived place takes no page.",
          "place",
          "Bring the place back first.",
        );
      case "forbidden":
        throw errors.forbidden(
          "Overwriting needs the permission to manage the place. Without overwrite, the import only creates what is new.",
        );
      case "already_chosen":
        throw errors.conflict(
          "The execution has started and goes on with what was chosen then.",
          "overwrite",
          "Request it without overwrite to go on.",
        );
      case "invalid_choice":
        throw errors.invalidRequest(
          result.reason === "unknown"
            ? "The import has no page or file with this number."
            : "The preview shows nothing to overwrite for this number, its outcome is not different.",
          `overwrite.${result.index}`,
          "Name only numbers that the preview lists with outcome=different.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
