import { listPlaceFiles } from "@/app/api/v1/files/place";
import { answerUpload } from "@/app/api/v1/files/upload";
import { placeFileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { projectParamsSchema } from "@/lib/api/endpoints/zugriff";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

export const GET = apiRoute({ access: "any" }, (context) => {
  const { projectId } = parseInput(
    projectParamsSchema,
    context.params,
    "parameter",
  );
  return listPlaceFiles(context, { kind: "project", id: projectId });
});

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const { projectId } = parseInput(
        projectParamsSchema,
        context.params,
        "parameter",
      );
      const url = new URL(context.request.url);
      const query = parseQuery(placeFileCreationQuerySchema, url);
      return { projectId, name: query.name, folderId: query.folder };
    }),
);
