import type { Actor } from "@/lib/auth/actor";
import { withSharedTransaction } from "@/lib/db";
import {
  CopyError,
  discardFiles,
  receiveFiles,
  releaseFiles,
  type ReceivedFile,
} from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import { ConversionError } from "@/lib/pages/collab";
import {
  prepareWrite,
  storeWithin,
  type ContentRefusal,
  type PreparedWrite,
  type StoredWrite,
  type WriteInput,
} from "./content-write";
import { filesOfImages, type ImageRefusal } from "./embedded-images";
import {
  draw,
  lookOf,
  patchesOfFile,
  readExcalidraw,
  viewOf,
  withFiles,
  type DrawInput,
  type DrawResult,
  type FileProblem,
} from "./format";
import { lockAnyVersion } from "./write";

/** The two ways to write the content over the API: single elements, or the whole board as a file. */

export type DrawRefusal = {
  status: "not_drawn";
  error: Extract<DrawResult, { ok: false }>["error"];
  /** The field, ID or name that is wrong. */
  at?: string;
};

/**
 * Adds, changes and removes elements. Without a revision it changes the board as it is, field by
 * field.
 */
export function prepareDrawing(
  actor: Actor,
  boardId: string,
  drawing: DrawInput,
  revision?: number,
) {
  return prepareWrite<DrawRefusal>(actor, boardId, {
    revision,
    checksFiles: true,
    make: ({ view, base }) => {
      const drawn = draw(view, drawing);
      if (drawn.ok) return { status: "made", ...drawn };
      const { error, at } = drawn;
      // The author has seen it, so somebody has removed it since.
      return error === "unknown_element" && at && base?.has(at)
        ? {
            status: "element_conflict",
            conflicts: [{ id: at, field: null }],
          }
        : { status: "not_drawn", error, at };
    },
  });
}

export type FileRefusal =
  | { status: "invalid_file"; problem: FileProblem; at?: string }
  /** It names images that are nowhere. */
  | { status: "missing_images" }
  | ImageRefusal
  /** The storage did not take the images it brings along. */
  | { status: "images_not_stored" };

export type PreparedFile = {
  status: "prepared";
  write: PreparedWrite<FileRefusal>;
  /** The images it brings along, for the place where the board was. */
  images: ReceivedFile[];
  placeId: string;
};

/**
 * Replaces the whole board by an `.excalidraw` file that was written from the revision. Only what
 * the file changes is written, so what others changed elsewhere stays. The images it brings along
 * are in the storage then, so pass the answer on to storeFile and, whatever happens, to discardFile.
 */
export async function prepareFile(
  actor: Actor,
  boardId: string,
  text: string,
  revision: number,
): Promise<PreparedFile | ContentRefusal | FileRefusal> {
  const file = readExcalidraw(text);
  const images = file.ok ? filesOfImages(file.images) : null;
  const refusal = ((): FileRefusal | null => {
    if (!file.ok) {
      const { problem, at } = file;
      return { status: "invalid_file", problem, at };
    }
    return images!.status === "ok" ? null : images!;
  })();
  let placeId = "";
  const input: WriteInput<FileRefusal> = {
    revision,
    displaces: "before_replace",
    checksFiles: true,
    make: ({ board, view, base }) => {
      if (refusal || !file.ok || images?.status !== "ok") return refusal!;
      placeId = board.placeId;
      const read = base ? viewOf(base.values()) : view.elements;
      const known = new Map(read.map((element) => [element.id, element]));
      if (file.withoutFile.some((id) => !known.has(id))) {
        return { status: "missing_images" };
      }
      const patches = patchesOfFile(
        read,
        withFiles(file.elements, file.images, images.stored),
      );
      return {
        status: "made",
        patches: view.withOrder(patches),
        details: { name: board.name, ...lookOf(file.appState) },
      };
    },
  };
  // Before anything is stored, so that most refusals cost nothing.
  const write = await prepareWrite(actor, boardId, input);
  if (write.status !== "prepared" || images?.status !== "ok") {
    return write as ContentRefusal | FileRefusal;
  }
  try {
    const received = await receiveFiles(actor, placeId, images.files);
    return { status: "prepared", write, images: received, placeId };
  } catch (error) {
    if (!(error instanceof CopyError)) throw error;
    log("error", "images of a board not stored", errorFields(error.cause));
    return { status: "images_not_stored" };
  }
}

class Refused extends Error {
  constructor(readonly refusal: ContentRefusal | FileRefusal) {
    super(refusal.status);
  }
}

/**
 * Stores what prepareFile has worked out, with the images as files. A refusal ends the transaction,
 * so that none of them stays. Throws a ConversionError when the board has left its place meanwhile.
 */
export async function storeFile(
  actor: Actor,
  boardId: string,
  { write, images, placeId }: PreparedFile,
): Promise<StoredWrite | ContentRefusal | FileRefusal> {
  try {
    return await withSharedTransaction(actor, async (client) => {
      if (images.length > 0) {
        const access = await lockAnyVersion(client, boardId);
        if (access.status !== "ok") throw new Refused(access);
        if (access.placeId !== placeId) {
          throw new ConversionError("conversion_busy");
        }
        await releaseFiles(actor, images);
      }
      const result = await storeWithin(client, actor, boardId, write);
      if (result.status !== "stored") throw new Refused(result);
      return result;
    });
  } catch (error) {
    if (error instanceof Refused) return error.refusal;
    throw error;
  }
}

/** Takes back the images that became no files. Never throws. */
export const discardFile = (actor: Actor, { images }: PreparedFile) =>
  discardFiles(actor, images);
