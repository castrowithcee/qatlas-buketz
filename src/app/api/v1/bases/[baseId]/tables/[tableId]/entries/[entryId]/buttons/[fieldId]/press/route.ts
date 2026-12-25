import { buttonParamsSchema } from "@/lib/api/endpoints/base-buttons";
import { ApiError, errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { pressButton } from "@/lib/automations";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const result = await pressButton(
    auth.actor,
    parseInput(buttonParamsSchema, params, "parameter"),
  );
  switch (result.status) {
    case "pressed":
      return Response.json(result.run);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this base.");
    case "locked":
    case "restricted":
      throw errors.baseProtected(result.status);
    case "unavailable":
      throw new ApiError({
        status: 409,
        code: "button_unavailable",
        message: "The button does nothing at the moment.",
        next: "Read the field: usable tells when it does. A manager of the base sets up its rule.",
      });
  }
});
