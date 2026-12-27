import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";
import { StorageLimitError } from "@/lib/db/storage-limit";
import {
  detectContentType,
  INLINE_CONTENT_TYPES,
  maxFileBytes,
  receiveUpload,
  scanSoon,
  SNIFFED_BYTES,
} from "@/lib/files";
import { readPublic, writePublic } from "@/lib/shares/public-access";
import { createStorageKey, getStorage, type ByteRange } from "@/lib/storage";
import { hashOf } from "./guest";
import { GUEST_LIMITS } from "./guest-rules";
import { UUID } from "./read";

/** The images that guests put on a board and see there. */

export type StoreGuestImageResult =
  /** Until the virus scan has released it nobody sees it, not even who uploaded it. */
  | { status: "stored"; fileId: string }
  | { status: "ended" | "view_only" }
  | {
      status:
        | "image_too_large"
        /** By its content it is none that a browser shows in place, such as an SVG. */
        | "unsupported_image"
        /** In number or size, for this session or the link. */
        | "too_many_images"
        /** The workspace takes no contents. A guest learns no more than that. */
        | "images_not_accepted";
    };

const notAccepted = (error: unknown): { status: "images_not_accepted" } => {
  if (!(error instanceof StorageLimitError)) throw error;
  return { status: "images_not_accepted" };
};

/**
 * Makes an image a file in the place of the board. The guest may put it on the board as long as the
 * session lasts. What does not become a file is left to the clean-up of the uploads.
 */
export async function storeGuestImage(
  session: string,
  content: Uint8Array,
): Promise<StoreGuestImageResult> {
  const size = content.byteLength;
  if (size > Math.min(GUEST_LIMITS.imageBytes, maxFileBytes())) {
    return { status: "image_too_large" };
  }
  const type = detectContentType(content.subarray(0, SNIFFED_BYTES));
  if (!INLINE_CONTENT_TYPES.has(type)) return { status: "unsupported_image" };
  const guest = hashOf(session);
  const storageKey = createStorageKey();
  const begun = await writePublic(async (client) => {
    const { rows } = await client.query<{
      status: "begun" | "view_only" | "too_many_images";
    }>("SELECT status FROM app.begin_guest_image($1, $2, $3, $4, $5, $6)", [
      guest,
      storageKey,
      size,
      GUEST_LIMITS.images,
      GUEST_LIMITS.sessionImageBytes,
      GUEST_LIMITS.linkImageBytes,
    ]);
    return { status: rows[0]?.status ?? ("ended" as const) };
  }).catch(notAccepted);
  const { status } = begun;
  if (status !== "begun") return { status };
  const stored = await receiveUpload(
    { storageKey },
    (async function* () {
      yield content;
    })(),
  );
  if (!stored) return { status: "image_too_large" };
  const fileId = randomUUID();
  const extension = type.slice("image/".length).replace("jpeg", "jpg");
  const isReleased = await writePublic(async (client) => {
    const { rows } = await client.query<{ released: boolean }>(
      "SELECT app.release_guest_image($1, $2, $3, $4, $5, $6, $7) AS released",
      [
        guest,
        storageKey,
        fileId,
        `Bild.${extension}`,
        type,
        stored.size,
        stored.sha256,
      ],
    );
    const { released } = rows[0]!;
    if (released) await scanSoon(client, { fileId, version: 1 });
    return released;
  }).catch(async (error: unknown) => {
    const refused = notAccepted(error);
    // The entry of the upload stays for the clean-up, which finds nothing more.
    await getStorage().delete(storageKey);
    return refused;
  });
  if (typeof isReleased === "object") return isReleased;
  return isReleased ? { status: "stored", fileId } : { status: "ended" };
}

export type GuestImage = {
  contentType: string;
  size: number;
  sha256: string;
  /** Opens the content, which whoever calls it must read to the end or destroy. */
  open(range?: ByteRange): Promise<Readable>;
};

/**
 * An image on the board, null for every other file whether or not it exists. It counts as shown once
 * the worker has followed the change that put it there, which takes up to a minute.
 */
export async function getGuestImage(
  session: string,
  fileId: string,
): Promise<GuestImage | null> {
  if (!UUID.test(fileId)) return null;
  const { rows } = await readPublic((client) =>
    client.query<Omit<GuestImage, "open"> & { storageKey: string }>(
      `SELECT content_type AS "contentType", size::double precision AS size, sha256,
              storage_key AS "storageKey"
         FROM app.read_board_image_as_guest($1, $2)`,
      [hashOf(session), fileId],
    ),
  );
  if (!rows[0]) return null;
  const { storageKey, ...image } = rows[0];
  return { ...image, open: (range) => getStorage().read(storageKey, range) };
}
