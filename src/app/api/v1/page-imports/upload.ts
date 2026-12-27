import { answerContent } from "@/app/api/v1/files/upload";
import { pageImportParamsSchema } from "@/lib/api/endpoints/seitenimport";
import { errors } from "@/lib/api/errors";
import { parseInput } from "@/lib/api/input";
import type { ApiContext } from "@/lib/api/route";
import {
  beginImportUpload,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_FILES,
  releaseImportUpload,
  type ImportUploadRefusal,
} from "@/lib/import/pages";
import { MAX_INPUT_BYTES } from "@/lib/reader/protocol";

function throwRefusal(
  { status }: ImportUploadRefusal,
  path: string | null,
): never {
  switch (status) {
    case "not_found":
      throw errors.notFound();
    case "unsafe_path":
      throw errors.invalidRequest(
        "The path is empty, absolute, too long, leads upwards or holds a backslash.",
        "path",
      );
    case "closed":
      throw errors.conflict(
        "The import takes no contents any more.",
        undefined,
        "Begin a new import.",
      );
    case "mixed":
      throw errors.conflict(
        "An import takes either an archive or files.",
        undefined,
        "Begin another import, or go on as before.",
      );
    case "too_many":
      throw errors.tooLarge(
        `An import takes at most ${MAX_IMPORT_FILES} files one by one.`,
        "body",
        "Send a ZIP with all of them to a new import.",
      );
    case "too_large":
      throw errors.tooLarge(
        path === null
          ? `The archive is larger than ${MAX_INPUT_BYTES} bytes.`
          : `The files of the import are together larger than ${MAX_IMPORT_BYTES} bytes.`,
        "body",
        "Split the collection into several imports.",
      );
  }
}

/** Answers a request whose body is an archive, or a file with the path that readPath gives. */
export function answerImportUpload(
  context: ApiContext,
  readPath: () => string | null,
): Promise<Response> {
  const { actor } = context.auth;
  return answerContent(context, {
    readTarget: () => ({
      importId: parseInput(pageImportParamsSchema, context.params, "parameter")
        .importId,
      path: readPath(),
    }),
    begin: async ({ importId, path }, size) => {
      const begun = await beginImportUpload(actor, importId, path, size);
      return begun.status === "begun" ? begun : throwRefusal(begun, path);
    },
    release: async (upload, content) => {
      const result = await releaseImportUpload(actor, upload, content);
      return result.status === "released"
        ? { status: "released", body: result.uploaded }
        : throwRefusal(result, upload.path);
    },
  });
}
