import {
  FILE_FIELDS,
  fileParamsSchema,
  fileQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { parseQuery, selectFields } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { getFile, type FileField } from "@/lib/files";

export const dynamic = "force-dynamic";

export const GET = apiRoute(
  { access: "any" },
  async ({ request, auth, params }) => {
    const { fileId } = parseInput(fileParamsSchema, params, "parameter");
    const { fields } = parseQuery(fileQuerySchema, new URL(request.url));
    const file = await getFile(
      auth.actor,
      fileId,
      selectFields(fields, FILE_FIELDS) as FileField[],
    );
    if (!file) throw errors.notFound();
    return Response.json(file);
  },
);
