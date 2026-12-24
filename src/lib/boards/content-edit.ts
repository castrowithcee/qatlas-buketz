import type { Actor } from "@/lib/auth/actor";
import { prepareWrite, type WriteInput } from "./content-write";
import {
  draw,
  lookOf,
  patchesOfFile,
  readExcalidraw,
  viewOf,
  type DrawInput,
  type DrawResult,
  type FileProblem,
} from "./format";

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
  /** It brings images along, or names some that are nowhere. */
  | { status: "embedded_images" | "missing_images" };

/**
 * Replaces the whole board by an `.excalidraw` file that was written from the revision. Only what
 * the file changes is written, so what others changed elsewhere stays.
 */
export function prepareFile(
  actor: Actor,
  boardId: string,
  text: string,
  revision: number,
) {
  const file = readExcalidraw(text);
  const refusal = ((): FileRefusal | null => {
    if (!file.ok) {
      const { problem, at } = file;
      return { status: "invalid_file", problem, at };
    }
    if (file.images.length > 0) return { status: "embedded_images" };
    return null;
  })();
  const input: WriteInput<FileRefusal> = {
    revision,
    displaces: "before_replace",
    checksFiles: true,
    make: ({ board, view, base }) => {
      if (refusal || !file.ok) return refusal!;
      const read = base ? viewOf(base.values()) : view.elements;
      const known = new Map(read.map((element) => [element.id, element]));
      if (file.withoutFile.some((id) => !known.has(id))) {
        return { status: "missing_images" };
      }
      const patches = patchesOfFile(read, file.elements);
      return {
        status: "made",
        patches: view.withOrder(patches),
        details: { name: board.name, ...lookOf(file.appState) },
      };
    },
  };
  return prepareWrite(actor, boardId, input);
}
