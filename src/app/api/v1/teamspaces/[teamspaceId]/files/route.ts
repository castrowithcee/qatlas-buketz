import { listPlaceFiles } from "@/app/api/v1/files/place";
import { answerUpload } from "@/app/api/v1/files/upload";
import { placeFileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { teamspaceParamsSchema } from "@/lib/api/endpoints/projektwissen";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute, type ApiContext } from "@/lib/api/route";

export const dynamic = "force-dynamic";

const teamspaceOf = ({ params }: ApiContext) =>
  parseInput(teamspaceParamsSchema, params, "parameter").teamspaceId;

export const GET = apiRoute({ access: "any" }, (context) =>
  listPlaceFiles(context, { kind: "teamspace", id: teamspaceOf(context) }),
);

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const teamspaceId = teamspaceOf(context);
      const url = new URL(context.request.url);
      const query = parseQuery(placeFileCreationQuerySchema, url);
      return { teamspaceId, name: query.name, folderId: query.folder };
    }),
);
