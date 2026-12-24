import { listPlaceFiles } from "@/app/api/v1/files/place";
import { answerUpload } from "@/app/api/v1/files/upload";
import { placeFileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { baseParamsSchema } from "@/lib/api/endpoints/bases";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";

export const dynamic = "force-dynamic";

const baseOf = ({ params }: ApiContext) =>
  parseInput(baseParamsSchema, params, "parameter").baseId;

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceFiles(context, { kind: "base", id: baseOf(context) }),
);

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const baseId = baseOf(context);
      const url = new URL(context.request.url);
      const query = parseQuery(placeFileCreationQuerySchema, url);
      return { baseId, name: query.name, folderId: query.folder };
    }),
);
