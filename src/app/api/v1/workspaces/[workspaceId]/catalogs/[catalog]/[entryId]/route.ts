import {
  catalogContracts,
  catalogEntryParamsSchema,
} from "@/lib/api/endpoints/kataloge";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeCatalogEntry } from "@/lib/catalogs";
import { changePageType } from "@/lib/pages/page-types";
import { requestedCatalog, throwRefusal } from "../shared";

export const dynamic = "force-dynamic";

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedCatalog(rawCatalog);
    const { workspaceId, entryId } = parseInput(
      catalogEntryParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      catalogContracts[catalog].change,
      request,
    );
    const based = { ...change, version: requestedVersion(request, version) };
    const at = [auth.actor, workspaceId] as const;
    const result =
      catalog === "page-types"
        ? await changePageType(...at, entryId, based)
        : await changeCatalogEntry(...at, catalog, entryId, based);
    switch (result.status) {
      case "changed":
        return Response.json(result.entry);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "invalid_after":
        throw errors.invalidRequest(
          "'after' must name another entry of this catalog.",
          "after",
        );
      case "invalid_default":
        throw errors.invalidRequest(
          "Only an active status of the category done can be set by the checkbox.",
          "isDefaultDone",
        );
      case "default_done":
        throw errors.conflict(
          "The checkbox of tasks sets this status.",
          "active",
          "Set isDefaultDone on another active status of the category done, then deactivate this one.",
        );
      case "last_open":
        throw errors.conflict(
          "This is the last active status of the category open.",
          "active",
          "Add or reactivate another status of the category open, then deactivate this one.",
        );
      default:
        return throwRefusal(result.status);
    }
  },
);
