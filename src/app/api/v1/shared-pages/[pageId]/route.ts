import { throwSharedRefusal } from "@/app/api/v1/shared-pages/refusal";
import { sharedPageChangeSchema } from "@/lib/api/endpoints/geteilte-seiten";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeSharedPage, getSharedPage } from "@/lib/shares";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId } = parseInput(pageParamsSchema, params, "parameter");
  const page = await getSharedPage(auth.actor, pageId);
  if (!page) throw errors.notFound();
  return Response.json(page);
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const { version, title } = await parseBody(sharedPageChangeSchema, request);
    const result = await changeSharedPage(auth.actor, pageId, {
      title,
      version: requestedVersion(request, version),
    });
    switch (result.status) {
      case "changed":
        return Response.json(result.page);
      case "version_conflict":
        throw errors.versionConflict(result.currentVersion);
      default:
        return throwSharedRefusal(result);
    }
  },
);
