import {
  templateChangeSchema,
  templateParamsSchema,
  templateQuerySchema,
} from "@/lib/api/endpoints/templates";
import { errors } from "@/lib/api/errors";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery, project } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { throwTemplateRefusal } from "@/app/api/v1/templates/refusal";
import { changeTemplate, deleteTemplate, getTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { templateId } = parseInput(
      templateParamsSchema,
      params,
      "parameter",
    );
    const { fields } = parseQuery(templateQuerySchema, new URL(request.url));
    const template = await getTemplate(auth.actor, templateId);
    if (!template) throw errors.notFound();
    return Response.json(
      fields === undefined ? template : project(template, fields.split(",")),
    );
  },
);

export const PATCH = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { templateId } = parseInput(
      templateParamsSchema,
      params,
      "parameter",
    );
    const { version, ...change } = await parseBody(
      templateChangeSchema,
      request,
    );
    const result = await changeTemplate(auth.actor, templateId, {
      version: requestedVersion(request, version),
      ...change,
    });
    return result.status === "changed"
      ? Response.json(result.template)
      : throwTemplateRefusal(result);
  },
);

export const DELETE = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { templateId } = parseInput(
      templateParamsSchema,
      params,
      "parameter",
    );
    const version = requestedVersion(request);
    const result = await deleteTemplate(auth.actor, templateId, version);
    return result.status === "deleted"
      ? new Response(null, { status: 204 })
      : throwTemplateRefusal(result);
  },
);
