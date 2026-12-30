import {
  pageVersionParamsSchema,
  pageVersionRestorationSchema,
} from "@/lib/api/endpoints/projektwissen";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  converting,
  throwContentRefusal,
} from "@/app/api/v1/pages/content-answer";
import {
  prepareRestoration,
  restorePageVersion,
  type ContentRefusal,
} from "@/lib/pages";

export const dynamic = "force-dynamic";

function throwRefusal(refusal: ContentRefusal): never {
  if (refusal.status !== "forbidden") return throwContentRefusal(refusal);
  throw errors.forbidden("The account may not restore versions of this page.");
}

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { pageId, number } = parseInput(
        pageVersionParamsSchema,
        params,
        "parameter",
      );
      const body = await parseBody(pageVersionRestorationSchema, request);
      const revision = requestedVersion(request, body.revision, "revision");
      const result = await converting(
        prepareRestoration(auth.actor, pageId, number, revision),
      );
      return result.status === "prepared"
        ? { pageId, restoration: result.restoration }
        : throwRefusal(result);
    },
  },
  async ({ auth }, { pageId, restoration }) => {
    const result = await converting(
      restorePageVersion(auth.actor, pageId, restoration),
    );
    if (result.status !== "restored") return throwRefusal(result);
    const { revision, version, title, labels, type, customFields } =
      result.page;
    return Response.json({
      revision,
      version,
      title,
      labels,
      type,
      customFields,
      blocks: restoration.change.changes.map(({ id, type, change }) => ({
        id,
        type,
        change,
      })),
      merged: result.merged,
    });
  },
);
