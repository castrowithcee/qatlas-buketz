import {
  basePageFormChangeSchema,
  basePageFormParamsSchema,
} from "@/lib/api/endpoints/base-page-forms";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { changeBasePageForm, resolveBasePageForm } from "@/lib/apps";
import { basePageFormRefusal } from "../answer";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { pageId, formId } = parseInput(
    basePageFormParamsSchema,
    params,
    "parameter",
  );
  const found = await resolveBasePageForm(auth.actor, pageId, formId);
  if (!found) throw errors.notFound();
  const { stored, form, gaps } = found;
  return Response.json({
    ...stored,
    opened: form,
    gaps: gaps.map(({ part, id, reason }) => ({ part, id, reason })),
  });
});

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId, formId } = parseInput(
      basePageFormParamsSchema,
      params,
      "parameter",
    );
    const { version, settings } = await parseBody(
      basePageFormChangeSchema,
      request,
    );
    const result = await changeBasePageForm(auth.actor, pageId, formId, {
      settings,
      version: requestedVersion(request, version),
    });
    if (!("form" in result)) throw basePageFormRefusal(result);
    return Response.json(result.form, {
      status: result.status === "created" ? 201 : 200,
    });
  },
);
