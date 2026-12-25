import {
  throwBaseAppRefusal,
  throwUnread,
} from "@/app/api/v1/bases/[baseId]/apps/answer";
import {
  baseAppDraftInputSchema,
  baseAppParamsSchema,
} from "@/lib/api/endpoints/apps";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { getBaseAppDraft, saveBaseAppDraft } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { baseId, appId } = parseInput(
    baseAppParamsSchema,
    params,
    "parameter",
  );
  const result = await getBaseAppDraft(auth.actor, baseId, appId);
  if (result.status !== "ok") return throwUnread(result.status);
  return Response.json(result.draft);
});

export const PUT = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { baseId, appId } = parseInput(
      baseAppParamsSchema,
      params,
      "parameter",
    );
    const { version, document } = await parseBody(
      baseAppDraftInputSchema,
      request,
    );
    const result = await saveBaseAppDraft(auth.actor, baseId, appId, {
      document,
      version: requestedVersion(request, version),
    });
    if (result.status !== "saved") return throwBaseAppRefusal(result);
    const { version: now, gaps } = result.draft;
    return Response.json({ version: now, gaps });
  },
);
