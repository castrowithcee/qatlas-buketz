import {
  listChangeSchema,
  listParamsSchema,
} from "@/lib/api/endpoints/kataloge";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeEntryList, deleteEntryList } from "@/lib/catalogs/lists";
import { requestedListedCatalog, throwRefusal } from "../../shared";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedListedCatalog(rawCatalog);
    const { workspaceId, listId } = parseInput(
      listParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(listChangeSchema, request);
    const result = await changeEntryList(
      auth.actor,
      workspaceId,
      catalog,
      listId,
      { ...change, version: requestedVersion(request, version) },
    );
    switch (result.status) {
      case "changed":
        return Response.json(result.list);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwRefusal(result.status);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedListedCatalog(rawCatalog);
    const { workspaceId, listId } = parseInput(
      listParamsSchema,
      params,
      "parameter",
    );
    const result = await deleteEntryList(
      auth.actor,
      workspaceId,
      catalog,
      listId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "deleted":
        return new Response(null, { status: 204 });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "last_list":
        throw errors.conflict(
          "This is the last list of the workspace.",
          "listId",
          "Add another list of the workspace, then delete this one.",
        );
      case "in_use":
        throw errors.conflict(
          "The project uses this list.",
          "listId",
          "Give the project another list with PATCH on /projects/{projectId}/catalogs, then delete this one.",
        );
      default:
        return throwRefusal(result.status);
    }
  },
);
