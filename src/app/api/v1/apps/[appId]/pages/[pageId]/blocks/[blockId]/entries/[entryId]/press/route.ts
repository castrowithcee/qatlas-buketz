import { appBlockEntryParamsSchema } from "@/lib/api/endpoints/app-entries";
import { ApiError, errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { pressAppButton } from "@/lib/apps";

export const dynamic = "force-dynamic";

export const POST = apiRoute({ access: "any" }, async ({ auth, params }) => {
  const { entryId, ...place } = parseInput(
    appBlockEntryParamsSchema,
    params,
    "parameter",
  );
  const result = await pressAppButton(auth.actor, place, entryId);
  switch (result.status) {
    case "pressed":
      return Response.json(result.run);
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account only reads in this app.");
    case "unavailable":
      throw new ApiError({
        status: 409,
        code: "button_unavailable",
        message: "The button does nothing at the moment.",
        next: "Try it later. A manager of the base sets up its rule.",
      });
  }
});
