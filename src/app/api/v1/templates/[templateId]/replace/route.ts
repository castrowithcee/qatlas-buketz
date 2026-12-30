import {
  templateParamsSchema,
  templateReplacementSchema,
} from "@/lib/api/endpoints/templates";
import { parseBody, parseInput, requestedVersion } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { opening } from "@/app/api/v1/boards/content-answer";
import { converting } from "@/app/api/v1/pages/content-answer";
import {
  savedAnswer,
  throwTemplateRefusal,
} from "@/app/api/v1/templates/refusal";
import { discardCopies } from "@/lib/files";
import { prepareReplacement, replaceTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  {
    access: "any",
    prepare: async ({ request, auth, params }) => {
      const { templateId } = parseInput(
        templateParamsSchema,
        params,
        "parameter",
      );
      const body = await parseBody(templateReplacementSchema, request);
      const version = requestedVersion(request, body.version);
      const prepared = await opening(
        converting(prepareReplacement(auth.actor, templateId)),
      );
      return prepared.status === "prepared"
        ? { templateId, version, prepared }
        : throwTemplateRefusal(prepared);
    },
    discard: ({ auth }, { prepared }) =>
      discardCopies(auth.actor, prepared.copies),
  },
  async ({ auth }, { templateId, version, prepared }) => {
    const result = await converting(
      replaceTemplate(auth.actor, templateId, version, prepared),
    );
    return result.status === "replaced"
      ? Response.json(savedAnswer(result))
      : throwTemplateRefusal(result);
  },
);
