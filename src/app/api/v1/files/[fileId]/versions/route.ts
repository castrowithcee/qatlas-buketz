import { answerUpload } from "@/app/api/v1/files/upload";
import {
  fileParamsSchema,
  fileVersionQuerySchema,
} from "@/lib/api/endpoints/dateien";
import { parseInput, requestedVersion } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) =>
    answerUpload(context, () => {
      const { request, params } = context;
      const { fileId } = parseInput(fileParamsSchema, params, "parameter");
      const { name } = parseQuery(fileVersionQuerySchema, new URL(request.url));
      return { fileId, name, version: requestedVersion(request) };
    }),
);
