import { listPlaceFiles } from "@/app/api/v1/files/place";
import { answerUpload } from "@/app/api/v1/files/upload";
import { placeFileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { personalParamsSchema } from "@/lib/api/endpoints/persoenlich";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";

export const dynamic = "force-dynamic";

const areaOf = ({ params }: ApiContext) =>
  parseInput(personalParamsSchema, params, "parameter").personalId;

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceFiles(context, { kind: "personal", id: areaOf(context) }),
);

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const personalId = areaOf(context);
      const url = new URL(context.request.url);
      const query = parseQuery(placeFileCreationQuerySchema, url);
      return { personalId, name: query.name, folderId: query.folder };
    }),
);
