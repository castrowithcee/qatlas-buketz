import { baseEntryRefusal } from "@/app/api/v1/bases/answer";
import { appFormSchema } from "@/lib/api/endpoints/app-forms";
import { basePageFormParamsSchema } from "@/lib/api/endpoints/base-page-forms";
import { ApiError } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { sendBasePageForm } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { pageId, formId } = parseInput(
      basePageFormParamsSchema,
      params,
      "parameter",
    );
    const { values } = await parseBody(appFormSchema, request);
    const result = await sendBasePageForm(auth.actor, pageId, formId, values);
    if (result.status === "unavailable") {
      throw new ApiError({
        status: 409,
        code: "form_unavailable",
        message: "The form cannot be sent at the moment.",
        next: "Keep what was filled in. GET the form for what it lacks. Send it with a new Idempotency-Key once that is done.",
      });
    }
    if (result.status !== "sent") throw baseEntryRefusal(result);
    return new Response(null, { status: 204 });
  },
);
