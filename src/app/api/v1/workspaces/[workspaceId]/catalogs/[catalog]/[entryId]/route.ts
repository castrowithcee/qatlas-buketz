import {
  catalogContracts,
  catalogEntryParamsSchema,
  entryDeletionQueries,
} from "@/lib/api/endpoints/kataloge";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { changeCatalogEntry } from "@/lib/catalogs";
import { deleteCatalogEntry } from "@/lib/catalogs/delete-entry";
import { changePageType } from "@/lib/pages/page-types";
import {
  requestedCatalog,
  requestedListedCatalog,
  throwRefusal,
} from "../shared";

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

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params: { catalog: rawCatalog, ...params } }) => {
    const catalog = requestedListedCatalog(rawCatalog);
    const { workspaceId, entryId } = parseInput(
      catalogEntryParamsSchema,
      params,
      "parameter",
    );
    const { replaceWith } = parseQuery(
      entryDeletionQueries[catalog],
      new URL(request.url),
    );
    const result = await deleteCatalogEntry(
      auth.actor,
      workspaceId,
      catalog,
      entryId,
      {
        version: requestedVersion(request),
        replaceWith: replaceWith === "none" ? null : replaceWith,
      },
    );
    switch (result.status) {
      case "deleted":
        return Response.json({ deleted: true, version: null });
      case "deactivated":
        return Response.json({ deleted: false, version: result.entry.version });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      case "invalid_replacement":
        throw errors.invalidRequest(
          catalog === "statuses"
            ? "'replaceWith' must name another active status of the same category and list."
            : "'replaceWith' must be none or name another active task type of the same list.",
          "replaceWith",
        );
      case "default_done":
        throw errors.conflict(
          "The checkbox of tasks sets this status.",
          "entryId",
          "Set isDefaultDone on another active status of the category done, then delete this one.",
        );
      case "last_open":
        throw errors.conflict(
          "This is the last active status of the category open.",
          "entryId",
          "Add or reactivate another status of the category open, then delete this one.",
        );
      default:
        return throwRefusal(result.status);
    }
  },
);
