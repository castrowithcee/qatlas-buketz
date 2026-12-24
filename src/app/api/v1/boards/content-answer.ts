import {
  ELEMENT_CORE_FIELDS,
  ELEMENT_FIELDS,
  elementCursorSchema,
  elementListQuerySchema,
} from "@/lib/api/endpoints/board-inhalt";
import { ApiError, errors, type ApiErrorInit } from "@/lib/api/errors";
import { requestedVersion } from "@/lib/api/input";
import {
  decodeCursor,
  encodeCursor,
  listResponse,
  parseQuery,
  project,
  selectFields,
} from "@/lib/api/query";
import {
  drawBoard,
  writeBoardFile,
  type BoardRefusal,
  type ContentRefusal,
  type DrawRefusal,
  type FileRefusal,
  type OpenBoard,
  type StoredWrite,
  type VersionRefusal,
} from "@/lib/boards";
import { BoardStateError, outlineOf } from "@/lib/boards/format";
import {
  MAX_ELEMENT_BYTES,
  MAX_ELEMENTS,
  MAX_ELEMENTS_PER_WRITE,
  MAX_FILE_BYTES,
} from "@/lib/boards/format/limits";
import { maxFileBytes } from "@/lib/files";
import { throwBoardRefusal } from "./refusal";

const READ_AGAIN =
  "Read the board again, apply the change to its current content and send it with a new Idempotency-Key.";
const CORRECT = "Correct it and send it with a new Idempotency-Key.";
/** Of an answer that refuses because of others. */
const MAX_CONFLICTS = 100;

/** Runs what opens a board. One that is damaged is told as that, never as an empty one. */
export async function opening<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof BoardStateError)) throw error;
    if (error.reason === "newer_format") {
      throw errors.conflict(
        "The board was written by a newer version of the app.",
        undefined,
        "Tell the operator to update the app.",
      );
    }
    throw new ApiError({
      status: 500,
      code: "board_damaged",
      message:
        "The stored content of the board is damaged and cannot be read. Nothing was changed.",
      next: "Tell the operator to restore it from a backup. Its saved versions can still be read.",
    });
  }
}

const NOSNIFF = { "X-Content-Type-Options": "nosniff" };
const etagOf = ({ revision }: OpenBoard) => ({ ETag: `"${revision}"` });
/**
 * Texts and links in the image come from others. Opened by itself, nothing in it may run, and it
 * loads images of this instance only, with the session of whoever looks at it.
 */
const SVG_HEADERS = {
  ...NOSNIFF,
  "Content-Type": "image/svg+xml; charset=utf-8",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-same-origin",
  "Referrer-Policy": "no-referrer",
};

export const svgAnswer = (board: OpenBoard) =>
  new Response(drawBoard(board), {
    headers: { ...SVG_HEADERS, ...etagOf(board) },
  });

export const fileAnswer = (board: OpenBoard) =>
  new Response(writeBoardFile(board), {
    headers: {
      ...NOSNIFF,
      "Content-Type": "application/json",
      ...etagOf(board),
    },
  });

export const elementAnswer = (board: OpenBoard, elementId: string) => {
  const element = board.elements.find(({ id }) => id === elementId);
  if (!element) throw errors.notFound();
  return Response.json(element, { headers: { ...NOSNIFF, ...etagOf(board) } });
};

/** A part of the overview, in the order of the layers. */
export function overviewAnswer(request: Request, board: OpenBoard): Response {
  const { limit, cursor, fields, type } = parseQuery(
    elementListQuerySchema,
    new URL(request.url),
  );
  const indexes = new Map(
    board.elements.map(({ id, index }) => [id, index as string]),
  );
  const types = type?.split(",");
  const all = outlineOf(board.elements);
  let from = 0;
  if (cursor !== undefined) {
    const last = decodeCursor(cursor, elementCursorSchema);
    from = all.findIndex(({ id }) => id === last.id) + 1;
    if (from === 0) {
      from = all.findIndex(({ id }) => indexes.get(id)! > last.index);
      if (from === -1) from = all.length;
    }
  }
  const matching = all
    .slice(from)
    .filter((element) => !types || types.includes(element.type));
  const selected = selectFields(fields, ELEMENT_CORE_FIELDS);
  const none = Object.fromEntries(ELEMENT_FIELDS.map((name) => [name, null]));
  const part = matching.slice(0, limit);
  const last = part.at(-1);
  const response = listResponse(
    request,
    part.map((element) => project({ ...none, ...element }, selected)),
    last && matching.length > limit
      ? // An index may be of any length, a cursor not.
        encodeCursor({
          id: last.id,
          index: indexes.get(last.id)!.slice(0, 200),
        })
      : null,
  );
  response.headers.set("ETag", `"${board.revision}"`);
  return response;
}

/** The revision a change is based on, where it may also go without one. */
export const optionalRevision = (request: Request, inBody?: number) =>
  inBody === undefined && !request.headers.has("if-match")
    ? undefined
    : requestedVersion(request, inBody, "revision");

export const replacedAnswer = ({ revision, report, board }: StoredWrite) => {
  const { added, changed, removed } = report;
  const { version, name } = board;
  return Response.json({ revision, version, name, added, changed, removed });
};

const refusal = (init: ApiErrorInit) => new ApiError(init);
const unprocessable = (
  code: string,
  message: string,
  field?: string,
  next = CORRECT,
) => refusal({ status: 422, code, message, field, next });
const tooLarge = (message: string) =>
  refusal({
    status: 413,
    code: "board_too_large",
    message,
    next: "Remove elements, or use another board.",
  });

export function throwContentRefusal(
  refused:
    ContentRefusal | DrawRefusal | FileRefusal | VersionRefusal | BoardRefusal,
): never {
  switch (refused.status) {
    case "history_hidden":
      throw errors.forbidden(
        "The account may not see the versions of this board.",
      );
    case "revision_expired":
      throw refusal({
        status: 409,
        code: "revision_expired",
        message: "A change can no longer be based on this revision.",
        field: "revision",
        next: READ_AGAIN,
      });
    case "unknown_revision":
      throw errors.invalidRequest(
        "The board has no such revision yet.",
        "revision",
        "Read the board and send the revision from its ETag.",
      );
    case "element_conflict":
      throw refusal({
        status: 409,
        code: "element_conflict",
        message:
          "Nothing was changed. Others changed the same fields since this revision.",
        next: READ_AGAIN,
        elements: refused.conflicts.slice(0, MAX_CONFLICTS),
      });
    case "unknown_file":
      throw unprocessable(
        "unknown_file",
        `An element names a file that does not exist in the place of the board or is hidden from this account: ${refused.file}.`,
        "file",
      );
    case "missing_images":
      throw unprocessable(
        "unknown_file",
        "An image names a file that is neither in the content nor in the storage.",
        "files",
      );
    case "unsupported_image":
      throw unprocessable(
        "unsupported_image",
        `Nothing was changed. An image is no PNG, JPEG, GIF or WebP by its content: ${refused.at}.`,
        "files",
        "Convert the image and send the file with a new Idempotency-Key.",
      );
    case "image_too_large":
      throw errors.tooLarge(
        `Nothing was changed. An image is larger than ${maxFileBytes()} bytes: ${refused.at}.`,
        "files",
        "Reduce the image and send the file with a new Idempotency-Key.",
      );
    case "images_not_stored":
      throw errors.unavailable(
        undefined,
        "Nothing was changed. The images could not be stored, because the storage did not take their contents.",
      );
    case "board_too_large":
      throw tooLarge(
        `The board would have more than ${MAX_ELEMENTS} elements or be too large to be stored.`,
      );
    case "invalid_change":
      throw unprocessable(
        "invalid_element",
        "An element would not be valid with this change.",
      );
    case "not_drawn":
      throw drawingRefusal(refused);
    case "invalid_file":
      throw fileProblem(refused);
    default:
      return throwBoardRefusal(refused);
  }
}

function drawingRefusal({ error, at }: DrawRefusal): ApiError {
  switch (error) {
    case "too_many_elements":
      return errors.tooLarge(
        `One call takes at most ${MAX_ELEMENTS_PER_WRITE} elements.`,
        "add",
        "Send them in several calls, or the whole board as a file.",
      );
    case "board_too_large":
      return tooLarge(`A board has at most ${MAX_ELEMENTS} elements.`);
    case "unknown_element":
      return unprocessable(
        error,
        `The board has no element and the call no ref '${at}'.`,
      );
    case "invalid_element":
      return unprocessable(
        error,
        at === "element_too_large"
          ? `An element would be larger than ${MAX_ELEMENT_BYTES} bytes.`
          : `An element would not be valid: ${at}.`,
      );
    case "duplicate_ref":
      return errors.invalidRequest(`The ref '${at}' is there twice.`, "ref");
    case "invalid_input":
      return errors.invalidRequest(
        `'${at}' is missing or does not fit this type of element.`,
        at,
      );
  }
}

function fileProblem({
  problem,
  at,
}: Extract<FileRefusal, { status: "invalid_file" }>): ApiError {
  switch (problem) {
    case "too_large":
      return errors.tooLarge(
        `The content is larger than ${MAX_FILE_BYTES} bytes.`,
        "elements",
        "Split the content into several boards.",
      );
    case "too_many_elements":
      return tooLarge(`A board has at most ${MAX_ELEMENTS} elements.`);
    case "invalid_json":
      return errors.invalidRequest("The body is not valid JSON.");
    default:
      return unprocessable(
        "invalid_content",
        `The content is no valid .excalidraw file of version 2: ${problem}${at ? ` (${at})` : ""}.`,
        "elements",
      );
  }
}
