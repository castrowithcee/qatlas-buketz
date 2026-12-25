import { appBlockParamsSchema } from "@/lib/api/endpoints/app-entries";
import { appFormSchema } from "@/lib/api/endpoints/app-forms";
import { ApiError, errors } from "@/lib/api/errors";
import { parseBody, parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { sendAppForm } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const place = parseInput(appBlockParamsSchema, params, "parameter");
    const { values } = await parseBody(appFormSchema, request);
    const result = await sendAppForm(auth.actor, place, values);
    switch (result.status) {
      case "sent":
        return new Response(null, { status: 204 });
      case "not_found":
        throw errors.notFound();
      case "forbidden":
        throw errors.forbidden("The account only reads in this app.");
      case "invalid_value":
        throw errors.invalidRequest(result.message, `values.${result.fieldId}`);
      case "unavailable":
        throw new ApiError({
          status: 409,
          code: "form_unavailable",
          message: "The form cannot be sent at the moment.",
          next: "Keep what was filled in. Whoever manages the app sees what the form lacks. Send it with a new Idempotency-Key once that is done.",
        });
    }
  },
);
