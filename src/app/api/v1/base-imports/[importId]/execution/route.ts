import {
  BASE_EXECUTION_CORE_FIELDS,
  baseExecutionListQuerySchema,
  baseExecutionSchema,
  baseImportNumberSchema,
  baseImportParamsSchema,
} from "@/lib/api/endpoints/base-imports";
import { archived } from "@/app/api/v1/bases/answer";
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
  listBaseExecution,
  requestBaseExecution,
  type BaseExecutionField,
} from "@/lib/import/bases";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { importId } = parseInput(
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { limit, cursor, fields, table, result, problems } = parseQuery(
      baseExecutionListQuerySchema,
      new URL(request.url),
    );
    const page = await listBaseExecution(auth.actor, importId, {
      limit,
      after: cursor
        ? decodeCursor(cursor, baseImportNumberSchema).number
        : null,
      table,
      result,
      withProblems: problems !== undefined,
      fields: selectFields(
        fields,
        BASE_EXECUTION_CORE_FIELDS,
      ) as BaseExecutionField[],
    });
    switch (page.status) {
      case "not_found":
        throw errors.notFound();
      case "not_shown":
        throw errors.conflict(
          "The preview of the import was not executed.",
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
      baseImportParamsSchema,
      params,
      "parameter",
    );
    const { version, overwrite } =
      (await request.clone().text()) === ""
        ? { version: undefined, overwrite: undefined }
        : await parseBody(baseExecutionSchema, request);
    const result = await requestBaseExecution(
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
      case "locked":
      case "restricted":
        throw errors.baseProtected(result.status);
      case "archived":
        throw archived();
      case "forbidden":
        throw errors.forbidden(
          "Overwriting entries needs the permission to manage the base. Without overwrite, the import only creates what is new.",
        );
      case "needs_manage":
        throw errors.forbidden(
          "The import adds tables, fields or options, which needs the permission to manage the base. Leave them out in the mapping, or map them to what is there.",
        );
      case "already_chosen":
        throw errors.conflict(
          "The execution has started and goes on with the entries that were chosen then.",
          "overwrite",
          "Request it without overwrite to go on. To choose others, begin a new import from the same source.",
        );
      case "invalid_choice":
        throw errors.invalidRequest(
          result.reason === "unknown"
            ? "No entry of the import has these ids in the source."
            : "The preview shows nothing to overwrite for this entry, its outcome is not different.",
          `overwrite.${result.index}`,
          "Name only entries that the preview lists with outcome=different.",
        );
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
    }
  },
);
