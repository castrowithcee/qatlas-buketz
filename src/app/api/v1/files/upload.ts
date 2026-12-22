import { errors } from "@/lib/api/errors";
import { runUpload } from "@/lib/api/idempotency";
import type { ApiContext } from "@/lib/api/route";
import {
  beginUpload,
  discardUpload,
  maxFileBytes,
  receiveUpload,
  releaseUpload,
  type UploadRefusal,
  type UploadTarget,
} from "@/lib/files";

function throwRefusal(refusal: UploadRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this project.");
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "version_conflict":
      throw errors.versionConflict(refusal.currentVersion);
  }
}

const tooLarge = () =>
  errors.tooLarge(
    `The file is larger than ${maxFileBytes()} bytes.`,
    "body",
    "Reduce the file and send it with a new Idempotency-Key.",
  );

/**
 * Answers a request whose body is a new file or a new version. readTarget validates the rest of the
 * request; it runs under the Idempotency-Key, which also keeps its refusals.
 */
export function answerUpload(
  { request, auth: { actor } }: ApiContext,
  readTarget: () => UploadTarget,
): Promise<Response> {
  return runUpload(request, actor, {
    begin: async () => {
      const target = readTarget();
      // Saves the transfer where the length is known. What counts is the limit on the stream.
      if (Number(request.headers.get("content-length")) > maxFileBytes()) {
        throw tooLarge();
      }
      const begun = await beginUpload(actor, target);
      return begun.status === "begun" ? begun.upload : throwRefusal(begun);
    },
    receive: async (upload, body) => {
      const content = await receiveUpload(upload, body);
      if (!content) throw tooLarge();
      return content;
    },
    release: async (upload, content) => {
      const result = await releaseUpload(actor, upload, content);
      return result.status === "released"
        ? Response.json(result.file, { status: 201 })
        : throwRefusal(result);
    },
    discard: (upload) => discardUpload(actor, upload),
  });
}
