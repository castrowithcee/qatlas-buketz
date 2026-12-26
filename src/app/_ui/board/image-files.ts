/** The images somebody adds to a board. */

import { INLINE_CONTENT_TYPES } from "@/lib/files/rules";
import { fileContentPath } from "@/lib/auth/routes";
import {
  placeFilesUrl,
  removeUpload,
  startUpload,
  subscribeUploads,
  uploadsOf,
  type UploadPlace,
} from "../uploads/uploads";
import type { BoardImages } from "./board-editor";

export const NOT_AN_IMAGE =
  "Auf ein Board kommen nur Bilder als PNG, JPEG, GIF oder WebP.";

export const isBoardImage = ({ type }: Blob) => INLINE_CONTENT_TYPES.has(type);

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const SCENE = "application/vnd.excalidraw+json\0";

/**
 * A PNG can hold a whole drawing. The editor would open that in place of the board, for everybody. So it only gets the
 * picture.
 */
export async function withoutScene(file: File): Promise<File> {
  if (file.type !== "image/png") return file;
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (PNG_SIGNATURE.some((byte, at) => bytes[at] !== byte)) return file;
  const view = new DataView(bytes.buffer);
  const text = new TextDecoder("latin1");
  const parts: Uint8Array<ArrayBuffer>[] = [bytes.subarray(0, 8)];
  let isChanged = false;
  for (let at = 8; at + 12 <= bytes.length;) {
    // Length, type and checksum besides the content.
    const end = at + 12 + view.getUint32(at);
    const type = text.decode(bytes.subarray(at + 4, at + 8));
    const start = text.decode(bytes.subarray(at + 8, at + 8 + SCENE.length));
    if (/^(?:tEXt|zTXt|iTXt)$/.test(type) && start === SCENE) isChanged = true;
    else parts.push(bytes.subarray(at, end));
    at = end;
  }
  return isChanged ? new File(parts, file.name, { type: file.type }) : file;
}

/** A file that was just added can be held back by the virus scan for a moment. */
const RETRIES_MS = [2_000, 5_000, 15_000, 60_000];

const canLoad = (url: string) =>
  new Promise<boolean>((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });

async function resolve(fileId: string): Promise<string | null> {
  const url = `${fileContentPath(fileId)}?disposition=inline`;
  if (await canLoad(url)) return url;
  for (const [at, delay] of RETRIES_MS.entries()) {
    await new Promise((done) => setTimeout(done, delay));
    // Another address, because the browser may remember that there was nothing.
    const again = `${url}#${at}`;
    if (await canLoad(again)) return again;
  }
  return null;
}

/** Where new images of a board go: into the storage, at the place of the board. */
export type ImageTarget = UploadPlace & { maxFileBytes: number };

/** The images of a board in the storage of the app. Without a target none can be added. */
export function storedImages(target: ImageTarget | null): BoardImages {
  if (!target) return { resolve };
  const scope = `board:${target.id}`;
  return {
    resolve,
    store: (file) =>
      new Promise((done, fail) => {
        if (!isBoardImage(file)) return fail(new Error(NOT_AN_IMAGE));
        const key = startUpload(
          scope,
          placeFilesUrl(target),
          file,
          () => {},
          target.maxFileBytes,
        );
        function check() {
          const upload = uploadsOf(scope).find((it) => it.key === key);
          if (upload?.status === "running") return;
          stop();
          if (upload) removeUpload(scope, key);
          const { stored, message } = upload ?? {};
          if (!stored) {
            fail(new Error(message ?? "Das Bild wurde nicht hochgeladen."));
          } else if (INLINE_CONTENT_TYPES.has(stored.contentType)) {
            done(stored.id);
          } else fail(new Error(NOT_AN_IMAGE));
        }
        const stop = subscribeUploads(check);
        check();
      }),
  };
}
