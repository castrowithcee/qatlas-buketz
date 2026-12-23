import {
  PAGE_RESPONSE_FIELDS,
  pageChangeSchema,
  pageParamsSchema,
  pageQuerySchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import {
  throwDeletionRefusal,
  throwPageRefusal,
} from "@/app/api/v1/pages/refusal";
import { withLinks } from "@/app/api/v1/links";
import { changePage, deletePage, getPage, type PageField } from "@/lib/pages";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { fields } = parseQuery(pageQuerySchema, new URL(request.url));
    return withLinks(
      auth.actor,
      "page",
      pageId,
      selectFields(fields, PAGE_RESPONSE_FIELDS),
      (own) => getPage(auth.actor, pageId, own as PageField[]),
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, ...change } = await parseBody(pageChangeSchema, request);
    const result = await changePage(auth.actor, pageId, {
      ...change,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.page);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwPageRefusal(result);
    }
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const result = await deletePage(
      auth.actor,
      pageId,
      requestedVersion(request),
    );
    switch (result.status) {
      case "deleted":
        return Response.json({ ...result.page, subpages: result.subpages });
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwDeletionRefusal(result);
    }
  },
);
