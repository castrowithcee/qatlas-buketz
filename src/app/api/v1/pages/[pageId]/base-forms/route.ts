import { basePageFormCreationSchema } from "@/lib/api/endpoints/base-page-forms";
import { pageParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { createBasePageForm } from "@/lib/apps";
import { basePageFormRefusal } from "./answer";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId } = parseInput(pageParamsSchema, params, "parameter");
    const body = await parseBody(basePageFormCreationSchema, request);
    const result = await createBasePageForm(auth.actor, pageId, body);
    if (result.status !== "created") throw basePageFormRefusal(result);
    return Response.json(result.form, { status: 201 });
  },
);
