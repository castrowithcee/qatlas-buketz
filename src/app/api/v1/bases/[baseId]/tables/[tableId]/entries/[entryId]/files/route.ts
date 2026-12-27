import { baseEntryFileRefusal } from "@/app/api/v1/bases/answer";
import { answerContent } from "@/app/api/v1/files/upload";
import { baseEntryParamsSchema } from "@/lib/api/endpoints/base-entries";
import { baseEntryUploadQuerySchema } from "@/lib/api/endpoints/base-entry-files";
import { parseInput } from "@/lib/api/input";
import { parseQuery } from "@/lib/api/query";
import { apiRoute } from "@/lib/api/route";
import { beginEntryUpload, releaseEntryUpload } from "@/lib/bases";

export const dynamic = "force-dynamic";

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) => {
    const { actor } = context.auth;
    return answerContent(context, {
      readTarget: () => {
        const url = new URL(context.request.url);
        const { name, field } = parseQuery(baseEntryUploadQuerySchema, url);
        const ref = parseInput(
          baseEntryParamsSchema,
          context.params,
          "parameter",
        );
        return { ...ref, name, fieldId: field };
      },
      begin: async (target, size) => {
        const begun = await beginEntryUpload(actor, target, size);
        if (
          begun.status === "file_limit" ||
          begun.status === "archived" ||
          begun.status === "locked" ||
          begun.status === "restricted"
        ) {
          throw baseEntryFileRefusal(begun);
        }
        return begun;
      },
      release: async (upload, content) => {
        const result = await releaseEntryUpload(actor, upload, content);
        if (
          result.status === "file_limit" ||
          result.status === "archived" ||
          result.status === "locked" ||
          result.status === "restricted"
        ) {
          throw baseEntryFileRefusal(result);
        }
        return result.status === "released"
          ? { status: "released", body: result.file }
          : result;
      },
    });
  },
);
