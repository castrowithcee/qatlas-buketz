import { countItems } from "@/app/api/v1/files/items";
import { dispensableDeletionSchema } from "@/lib/api/endpoints/dateiaufraeumen";
import { errors } from "@/lib/api/errors";
import { parseBody } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import { trashDispensableFiles } from "@/lib/files";
import { withoutSymbols } from "../list";

export const dynamic = "force-dynamic";

export const POST = apiRoute(
  { access: "any", changes: countItems },
  async ({ request, auth }) => {
    const { files } = await parseBody(dispensableDeletionSchema, request);
    const result = await trashDispensableFiles(auth.actor, files);
    if (result.status === "invalid") {
      throw errors.invalidRequest("These files cannot be deleted.", "files");
    }
    return Response.json({
      deleted: result.deleted,
      kept: result.kept.map(({ uses, ...file }) => ({
        ...file,
        ...(uses && { uses: withoutSymbols(uses) }),
      })),
    });
  },
);
