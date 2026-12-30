import {
  templateParamsSchema,
  templateUseSchema,
} from "@/lib/api/endpoints/templates";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import { throwUseRefusal } from "@/app/api/v1/templates/refusal";
import { discardCopies } from "@/lib/files";
import {
  copiesOf,
  createFromTemplate,
  prepareFromTemplate,
} from "@/lib/templates";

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
      const body = await parseBody(templateUseSchema, request);
      const { pageId, parentId = null, title, ...targets } = body;
      const prepared = await converting(
        prepareFromTemplate(
          auth.actor,
          templateId,
          pageId === undefined
            ? { place: namedPlace(targets)!, parentId, title }
            : { pageId },
        ),
      );
      return prepared.status === "prepared"
        ? prepared
        : throwUseRefusal(prepared);
    },
    discard: ({ auth }, prepared) =>
      discardCopies(auth.actor, copiesOf(prepared)),
  },
  async ({ auth }, prepared) => {
    const result = await converting(createFromTemplate(auth.actor, prepared));
    if (result.status !== "created") return throwUseRefusal(result);
    const { kind, id, pages, files } = result;
    return Response.json({ kind, id, pages, files }, { status: 201 });
  },
);
