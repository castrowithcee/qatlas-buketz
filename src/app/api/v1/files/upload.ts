import { errors } from "@/lib/api/errors";
import { runUpload } from "@/lib/api/idempotency";
import type { ApiContext } from "@/lib/api/route";
import {
  beginUpload,
  discardUpload,
  maxFileBytes,
  receiveUpload,
  releaseUpload,
  type PendingContent,
  type ReceivedContent,
  type UploadRefusal,
  type UploadTarget,
} from "@/lib/files";

export function throwRefusal(refusal: UploadRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
    case "archived":
      throw errors.conflict(
        "An archived place takes no file.",
        "place",
        "Bring the place back first.",
      );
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

type Steps<Target, Upload extends PendingContent> = {
  /** Validates the rest of the request. */
  readTarget: () => Target;
  begin: (
    target: Target,
    /** What the request announces, null when it does not. */
    size: number | null,
  ) => Promise<{ status: "begun"; upload: Upload } | UploadRefusal>;
  /** body is the answer. */
  release: (
    upload: Upload,
    content: ReceivedContent,
  ) => Promise<{ status: "released"; body: object } | UploadRefusal>;
};

/**
 * Answers a request whose body is the content of a file. The steps run under the Idempotency-Key,
 * which also keeps their refusals.
 */
export function answerContent<Target, Upload extends PendingContent>(
  { request, auth: { actor }, charge }: ApiContext,
  { readTarget, begin, release }: Steps<Target, Upload>,
): Promise<Response> {
  return runUpload(request, actor, {
    maxBytes: maxFileBytes(),
    charge: () => charge(1),
    begin: async () => {
      const target = readTarget();
      // Saves the transfer where the length is known. What counts is the limit on the stream.
      const length = request.headers.get("content-length");
      if (Number(length) > maxFileBytes()) throw tooLarge();
      const begun = await begin(
        target,
        length === null ? null : Number(length),
      );
      return begun.status === "begun" ? begun.upload : throwRefusal(begun);
    },
    receive: async (upload, body) => {
      const content = await receiveUpload(upload, body);
      if (!content) throw tooLarge();
      return content;
    },
    release: async (upload, content) => {
      const result = await release(upload, content);
      return result.status === "released"
        ? Response.json(result.body, { status: 201 })
        : throwRefusal(result);
    },
    discard: (upload) => discardUpload(actor, upload),
  });
}

/** Answers a request whose body is a new file or a new version. */
export function answerUpload(
  context: ApiContext,
  readTarget: () => UploadTarget,
): Promise<Response> {
  const { actor } = context.auth;
  return answerContent(context, {
    readTarget,
    begin: (target, size) => beginUpload(actor, target, size),
    release: async (upload, content) => {
      const result = await releaseUpload(actor, upload, content);
      return result.status === "released"
        ? { status: "released", body: result.file }
        : result;
    },
  });
}
