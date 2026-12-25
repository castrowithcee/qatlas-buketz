import { MARKDOWN_MEDIA_TYPE } from "@/lib/api/endpoints/projektwissen";
import { ApiError, errors, type ApiErrorInit } from "@/lib/api/errors";
import {
  CONTENT_MAX_BYTES,
  type ContentFormat,
  type ContentRefusal,
  type WriteReport,
} from "@/lib/pages";
import { ConversionError } from "@/lib/pages/collab";
import { PAGE_HTML_HEADERS } from "@/lib/pages/format/html-headers";

const READ_AGAIN =
  "Read the page again, apply the change to its current content and send it with a new Idempotency-Key.";

// A browser must not guess HTML from content that others wrote.
const headersOf = (type: string) => ({
  "Content-Type": type,
  "X-Content-Type-Options": "nosniff",
});
/** Of an answer with the content of a page or of one of its versions. */
export const CONTENT_HEADERS: Record<ContentFormat, Record<string, string>> = {
  markdown: headersOf(`${MARKDOWN_MEDIA_TYPE}; charset=utf-8`),
  html: PAGE_HTML_HEADERS,
  json: headersOf("application/json"),
};

/** Runs what converts content. When there is no time for that, the client shall try again. */
export async function converting<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (
      error instanceof ConversionError &&
      error.code !== "conversion_failed"
    ) {
      throw errors.unavailable();
    }
    throw error;
  }
}

/** Without the value of a note, which quotes the content. */
export const reportNotes = ({ notes, omittedNotes }: WriteReport) => ({
  notes: notes.map(({ code, line }) => ({ code, line })),
  omittedNotes,
});

export function throwContentRefusal(refusal: ContentRefusal): never {
  switch (refusal.status) {
    case "not_found":
      throw errors.notFound();
    case "forbidden":
      throw errors.forbidden("The account may not edit in this place.");
    case "restricted":
      throw errors.pageRestricted();
    case "locked":
      throw errors.pageLocked();
    case "invalid":
      throw errors.invalidRequest(refusal.message, refusal.field);
    case "too_large":
      throw errors.tooLarge(
        `The content is larger than ${CONTENT_MAX_BYTES} bytes.`,
        "content",
        "Split the content into several pages.",
      );
    case "unknown_revision":
      throw errors.invalidRequest(
        "The page has no such revision yet.",
        "revision",
        "Read the page and send the revision from its ETag.",
      );
    case "revision_expired":
      throw conflict("revision_expired", {
        message: "A change can no longer be based on this revision.",
        field: "revision",
        next: READ_AGAIN,
      });
    case "unknown_target": {
      const { kind, id } = refusal.target;
      throw errors.invalidRequest(
        `The content points to an object that does not exist or is hidden from this account: ${kind} ${id}.`,
        "content",
      );
    }
    case "refused":
      throw conversionRefusal(refusal.error);
  }
}

const conflict = (
  code: string,
  init: Omit<ApiErrorInit, "status" | "code">,
): ApiError => new ApiError({ status: 409, code, ...init });

const unprocessable = (
  code: string,
  message: string,
  blocks?: string[],
): ApiError =>
  new ApiError({
    status: 422,
    code,
    message,
    field: "content",
    next: "Correct the content and send it with a new Idempotency-Key.",
    blocks,
  });

function conversionRefusal(
  error: Extract<ContentRefusal, { status: "refused" }>["error"],
): ApiError {
  switch (error.code) {
    case "unknown_section":
      return errors.notFound();
    case "anchor_missing":
      return conflict("block_conflict", {
        message:
          "Nothing was changed. The page does not have the block to insert after.",
        next: READ_AGAIN,
        blocks: error.blocks,
      });
    case "not_between_blocks":
      return errors.invalidRequest(
        "Content cannot be inserted after a list item, a table row or a column.",
        "position",
      );
    case "content_would_be_lost":
      return conflict(error.code, {
        message:
          "Nothing was changed. The content lacks what Markdown shows only as a directive.",
        next: "Put back what shall stay. Name what may go in 'allow_loss' and send it with a new Idempotency-Key.",
        losses: error.losses,
      });
    case "block_conflict":
      return conflict(error.code, {
        message:
          "Nothing was changed. The change would remove, move or convert blocks that others changed in the meantime.",
        next: READ_AGAIN,
        blocks: error.blocks,
      });
    case "newer_format":
      return errors.conflict(
        "The page was written by a newer version of the app and can only be read.",
        undefined,
        "Tell the operator to update the app.",
      );
    case "page_too_large":
      return new ApiError({
        status: 413,
        code: error.code,
        message: `The page would have more than ${error.limit} ${error.of === "blocks" ? "blocks" : "bytes in its stored state"}.`,
        field: "content",
        next: "Split the content into several pages.",
      });
    case "unknown_placeholder":
      return unprocessable(
        error.code,
        "The page has no block for an '::unsupported' directive. Such a block can only be kept, moved or removed.",
        error.placeholders.flatMap(({ id }) => id ?? []),
      );
    case "invalid_result": {
      const limit = error.issues.find(
        ({ code }) => code === "too_deep" || code === "paragraph_too_complex",
      );
      return unprocessable(
        limit?.code ?? "invalid_content",
        limit
          ? `Blocks exceed the limit of ${limit.limit}.`
          : "Blocks would break a rule of the format.",
        [...new Set(error.issues.flatMap(({ blockId }) => blockId ?? []))],
      );
    }
    default:
      // A limit of the reader.
      return unprocessable(
        error.code,
        `The content exceeds a limit${error.line === undefined ? "" : ` in line ${error.line}`}${error.limit === undefined ? "" : `: at most ${error.limit}`}.`,
      );
  }
}
