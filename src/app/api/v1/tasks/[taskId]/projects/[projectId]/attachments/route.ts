import { answerContent } from "@/app/api/v1/files/upload";
import { placementParamsSchema } from "@/lib/api/endpoints/aufgaben";
import { fileCreationQuerySchema } from "@/lib/api/endpoints/dateien";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { beginAttachment, releaseAttachment } from "@/lib/files";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) => {
    const { actor } = context.auth;
    return answerContent(context, {
      readTarget: () => ({
        ...parseInput(placementParamsSchema, context.params, "parameter"),
        ...parseQuery(fileCreationQuerySchema, new URL(context.request.url)),
      }),
      begin: (target, size) => beginAttachment(actor, target, size),
      release: async (upload, content) => {
        const result = await releaseAttachment(actor, upload, content);
        return result.status === "released"
          ? { status: "released", body: result.attachment }
          : result;
      },
    });
  },
);
