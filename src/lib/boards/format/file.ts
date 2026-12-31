/** The `.excalidraw` file, as the way in and out of a board. A file from outside is checked as a whole. */

import { complete } from "./defaults";
import {
  fileOf,
  isFileId,
  isObject,
  parseElement,
  type BoardElement,
  type Fields,
} from "./element";
import { MAX_ELEMENTS, MAX_FILE_BYTES, MAX_FILE_IMAGES } from "./limits";

export interface BoardAppState {
  viewBackgroundColor: string;
  gridSize: number | null;
  gridModeEnabled: boolean;
}

export const DEFAULT_APP_STATE: BoardAppState = {
  viewBackgroundColor: "#ffffff",
  gridSize: null,
  gridModeEnabled: false,
};

/** In place of the ID of a file that whoever gets the file must not learn of. It names no file. */
const HIDDEN_FILE = "hidden";

/**
 * Takes the elements as they are shown. The images stay in the storage: the file names them by their ID, and
 * `fileIds` lists the ones the caller needs. Those that `mayName` denies are left out of both.
 */
export function writeExcalidraw(
  elements: readonly BoardElement[],
  appState: BoardAppState = DEFAULT_APP_STATE,
  mayName: (fileId: string) => boolean = () => true,
): { json: string; fileIds: string[] } {
  const fileIds = new Set<string>();
  const written = elements.map((shown) => {
    const file = fileOf(shown);
    const isHidden = file !== undefined && !mayName(file);
    const element = isHidden ? withFile(shown, undefined) : shown;
    const isImage = element.type === "image";
    if (isImage && file && !isHidden) fileIds.add(file);
    const fileId = isImage ? (isHidden ? HIDDEN_FILE : file) : undefined;
    return {
      boundElements: null,
      ...complete(element),
      // Also in place of one that an element may have as a field of its own.
      fileId,
      version: 1,
      versionNonce: 0,
      updated: 1,
      isDeleted: false,
    };
  });
  const { viewBackgroundColor, gridSize, gridModeEnabled } = appState;
  const json = JSON.stringify({
    type: "excalidraw",
    version: 2,
    source: "qatlas-one",
    elements: written,
    appState: { viewBackgroundColor, gridSize, gridModeEnabled },
    files: {},
  });
  return { json, fileIds: [...fileIds] };
}

export interface EmbeddedImage {
  /** As the file calls it. */
  fileId: string;
  mimeType: string;
  bytes: Uint8Array;
  elementIds: string[];
}

export type FileProblem =
  | "too_large"
  | "invalid_json"
  | "not_excalidraw"
  | "unknown_version"
  | "invalid_structure"
  | "invalid_element"
  | "duplicate_id"
  | "too_many_elements"
  | "invalid_file";

export type FileResult =
  | {
      ok: true;
      elements: BoardElement[];
      appState: BoardAppState;
      /** To be put into the storage, see withFiles. */
      images: EmbeddedImage[];
      /** Files of the storage that elements name. The caller checks that the author may use them. */
      fileIds: string[];
      /** Images whose file is neither in here nor in the storage, by their element. */
      withoutFile: string[];
    }
  | {
      ok: false;
      problem: FileProblem;
      /** The reason for an invalid element. */
      at?: string;
    };

class Problem extends Error {
  constructor(
    readonly problem: FileProblem,
    readonly at?: string,
  ) {
    super(problem);
  }
}

const EMBEDDED = /^data:(image\/[a-z0-9.+-]{1,100});base64,/i;

/**
 * The bytes of an embedded image, null for anything else. The characters are not matched as a whole: V8 keeps a way
 * back for each of them once a process has compiled many patterns, and runs out of stack with a few megabytes.
 */
function embeddedIn(url: string) {
  const head = EMBEDDED.exec(url);
  if (!head) return null;
  const data = url.slice(head[0].length);
  const end = data.endsWith("==") ? -2 : data.endsWith("=") ? -1 : undefined;
  const digits = data.slice(0, end);
  if (digits === "" || /[^A-Za-z0-9+/]/.test(digits)) return null;
  return {
    mimeType: head[1]!.toLowerCase(),
    bytes: new Uint8Array(Buffer.from(data, "base64")),
  };
}

function readAppState(value: unknown): BoardAppState {
  if (value === undefined) return DEFAULT_APP_STATE;
  if (!isObject(value)) throw new Problem("invalid_structure");
  const {
    viewBackgroundColor = DEFAULT_APP_STATE.viewBackgroundColor,
    gridSize = null,
    gridModeEnabled = false,
  } = value;
  if (
    typeof viewBackgroundColor !== "string" ||
    viewBackgroundColor.length > 32 ||
    !(gridSize === null || Number.isFinite(gridSize)) ||
    typeof gridModeEnabled !== "boolean"
  ) {
    throw new Problem("invalid_structure");
  }
  return {
    viewBackgroundColor,
    gridSize: gridSize as number | null,
    gridModeEnabled,
  };
}

function read(text: string): Extract<FileResult, { ok: true }> {
  if (text.length > MAX_FILE_BYTES) throw new Problem("too_large");
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Problem("invalid_json");
  }
  if (!isObject(data) || data.type !== "excalidraw") {
    throw new Problem("not_excalidraw");
  }
  if (data.version !== 2) throw new Problem("unknown_version");
  const { elements: list, files = {} } = data;
  if (!Array.isArray(list) || !isObject(files)) {
    throw new Problem("invalid_structure");
  }

  const elements = new Map<string, BoardElement>();
  const images = new Map<string, EmbeddedImage>();
  const withoutFile: string[] = [];
  for (const value of list as unknown[]) {
    if (!isObject(value)) throw new Problem("invalid_structure");
    if (value.isDeleted === true) continue;
    if (elements.size === MAX_ELEMENTS) {
      throw new Problem("too_many_elements");
    }
    const { fileId, ...fields }: Fields = value;
    const parsed = parseElement(fields);
    if (!parsed.ok) throw new Problem("invalid_element", parsed.reason);
    let { element } = parsed;
    if (elements.has(element.id)) throw new Problem("duplicate_id", element.id);

    if (element.type === "image" && typeof fileId === "string") {
      if (Object.hasOwn(files, fileId)) {
        // The new file replaces whatever the element named.
        element = withFile(element, undefined);
        const known = images.get(fileId);
        if (known) known.elementIds.push(element.id);
        else images.set(fileId, readImage(fileId, files[fileId], element.id));
        if (images.size > MAX_FILE_IMAGES) throw new Problem("invalid_file");
      } else if (!fileOf(element) && isFileId(fileId)) {
        element = withFile(element, fileId);
      } else if (!fileOf(element)) {
        withoutFile.push(element.id);
      }
    }
    elements.set(element.id, element);
  }

  return {
    ok: true,
    elements: [...elements.values()],
    appState: readAppState(data.appState),
    images: [...images.values()],
    fileIds: [
      ...new Set(
        [...elements.values()].map(fileOf).filter((id) => id !== undefined),
      ),
    ],
    withoutFile,
  };
}

function readImage(
  fileId: string,
  entry: unknown,
  elementId: string,
): EmbeddedImage {
  const url = isObject(entry) ? entry.dataURL : undefined;
  // Only embedded bytes: an address would be fetched from somewhere else.
  const image = typeof url === "string" ? embeddedIn(url) : null;
  if (!image) throw new Problem("invalid_file", fileId);
  return { fileId, ...image, elementIds: [elementId] };
}

/** The image with this file of the storage, or without one. */
export function withFile(
  element: BoardElement,
  file: string | undefined,
): BoardElement {
  const data: Fields = { ...(element.customData as Fields | null | undefined) };
  if (file) data.file = file;
  else delete data.file;
  return { ...element, customData: data };
}

export function readExcalidraw(text: string): FileResult {
  try {
    return read(text);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    return { ok: false, problem: error.problem, at: error.at };
  }
}

/** Names the files of the storage that now hold the embedded images. */
export function withFiles(
  elements: readonly BoardElement[],
  images: readonly EmbeddedImage[],
  /** From the ID in the imported file to the one in the storage. */
  stored: ReadonlyMap<string, string>,
): BoardElement[] {
  const fileByElement = new Map(
    images.flatMap(({ fileId, elementIds }) =>
      elementIds.map((id) => [id, stored.get(fileId)] as const),
    ),
  );
  return elements.map((element) => {
    const file = fileByElement.get(element.id);
    return file ? withFile(element, file) : element;
  });
}
