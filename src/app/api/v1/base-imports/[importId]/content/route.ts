import { answerContent } from "@/app/api/v1/files/upload";
import { baseImportParamsSchema } from "@/lib/api/endpoints/base-imports";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import { apiRoute } from "@/lib/api/route";
import {
  beginBaseUpload,
  MAX_BASE_FILE_BYTES,
  releaseBaseUpload,
  type BaseUploadRefusal,
} from "@/lib/import/bases";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";

export const dynamic = "force-dynamic";

function throwRefusal({ status }: BaseUploadRefusal): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "closed":
      throw errors.conflict(
        "The import takes no file any more.",
        undefined,
        "Begin a new import.",
      );
    case "too_large":
      throw errors.tooLarge(
        `The file is larger than ${MAX_BASE_FILE_BYTES} bytes, or as a ZIP than ${MAX_INPUT_BYTES} bytes.`,
        "body",
        "Split it into several imports, for example one per table.",
      );
  }
}

// The path is excluded in src/proxy.ts, otherwise the body would arrive cut off.
export const POST = apiRoute(
  { access: "any", idempotent: "upload" },
  (context) => {
    const { actor } = context.auth;
    return answerContent(context, {
      readTarget: () => {
        const { importId } = parseInput(
          baseImportParamsSchema,
          context.params,
          "parameter",
        );
        // Saves the transfer where the length is known.
        const length = Number(context.request.headers.get("content-length"));
        if (length > MAX_INPUT_BYTES) throwRefusal({ status: "too_large" });
        return importId;
      },
      begin: async (importId, size) => {
        const begun = await beginBaseUpload(actor, importId, size);
        return begun.status === "begun" ? begun : throwRefusal(begun);
      },
      release: async (upload, content) => {
        const result = await releaseBaseUpload(actor, upload, content);
        return result.status === "released"
          ? { status: "released", body: { bytes: result.bytes } }
          : throwRefusal(result);
      },
    });
  },
);
