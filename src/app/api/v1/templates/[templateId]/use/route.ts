import {
  templateParamsSchema,
  templateUseSchema,
} from "@/lib/api/endpoints/templates";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { converting } from "@/app/api/v1/pages/content-answer";
import { namedPlace } from "@/app/api/v1/pages/place";
import {
  throwPlaceUseRefusal,
  throwUseRefusal,
} from "@/app/api/v1/templates/refusal";
import type { Actor } from "@/lib/auth/actor";
import { discardCopies } from "@/lib/files";
import {
  chooseUse,
  copiesOf,
  createFromTemplate,
  createPlace,
  orderPlace,
  prepareFromTemplate,
  preparePlace,
  type PreparedPlace,
} from "@/lib/templates";

export const dynamic = "force-dynamic";

/** What takes too long for a request is only ordered in it. */
async function preparePlaceUse(
  actor: Actor,
  templateId: string,
  name: string,
): Promise<
  { order: { templateId: string; name: string } } | { place: PreparedPlace }
> {
  const choice = await chooseUse(actor, templateId, name);
  if (choice.status === "large") return { order: { templateId, name } };
  if (choice.status !== "small") return throwPlaceUseRefusal(choice);
  const place = await converting(preparePlace(actor, templateId, name));
  return place.status === "prepared" ? { place } : throwPlaceUseRefusal(place);
}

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
      const { pageId, parentId = null, title, name, ...targets } = body;
      if (name !== undefined) {
        return preparePlaceUse(auth.actor, templateId, name);
      }
      const content = await converting(
        prepareFromTemplate(
          auth.actor,
          templateId,
          pageId === undefined
            ? { place: namedPlace(targets)!, parentId, title }
            : { pageId },
        ),
      );
      return content.status === "prepared"
        ? { content }
        : throwUseRefusal(content);
    },
    discard: async ({ auth }, prepared) => {
      if ("order" in prepared) return;
      const made = "place" in prepared ? prepared.place : prepared.content;
      await discardCopies(auth.actor, copiesOf(made));
    },
  },
  async ({ auth }, prepared) => {
    if ("order" in prepared) {
      const { templateId, name } = prepared.order;
      const result = await orderPlace(auth.actor, templateId, name);
      return result.status === "ordered"
        ? Response.json(result.use, { status: 202 })
        : throwPlaceUseRefusal(result);
    }
    if ("place" in prepared) {
      const result = await converting(createPlace(auth.actor, prepared.place));
      if (result.status !== "created") return throwPlaceUseRefusal(result);
      const { kind, id, pages, files, tasks, omitted } = result;
      return Response.json(
        { ...{ kind, id, pages, files }, tasks, omitted },
        { status: 201 },
      );
    }
    const result = await converting(
      createFromTemplate(auth.actor, prepared.content),
    );
    if (result.status !== "created") return throwUseRefusal(result);
    const { kind, id, pages, files } = result;
    return Response.json({ kind, id, pages, files }, { status: 201 });
  },
);
