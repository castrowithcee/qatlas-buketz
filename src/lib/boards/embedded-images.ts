import { createHash } from "node:crypto";
import {
  detectContentType,
  INLINE_CONTENT_TYPES,
  maxFileBytes,
  newEmbeddedFile,
  SNIFFED_BYTES,
  type EmbeddedFile,
} from "@/lib/files";
import type { EmbeddedImage } from "./format";

export type ImageRefusal = {
  status:
    /** By its content it is none that a browser shows in place, such as an SVG. */
    "unsupported_image" | "image_too_large";
  /** As the imported file calls it. */
  at: string;
};

/**
 * The files for the images that an imported board brings along, one for each content, and which
 * file each image is. Whatever type the imported file claims, the content decides.
 */
export function filesOfImages(
  images: readonly EmbeddedImage[],
):
  | { status: "ok"; files: EmbeddedFile[]; stored: Map<string, string> }
  | ImageRefusal {
  const byContent = new Map<string, EmbeddedFile>();
  const stored = new Map<string, string>();
  for (const { fileId, bytes } of images) {
    const type = detectContentType(bytes.subarray(0, SNIFFED_BYTES));
    if (!INLINE_CONTENT_TYPES.has(type)) {
      return { status: "unsupported_image", at: fileId };
    }
    if (bytes.byteLength > maxFileBytes()) {
      return { status: "image_too_large", at: fileId };
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    let file = byContent.get(hash);
    if (!file) {
      const extension = type.slice("image/".length).replace("jpeg", "jpg");
      const name = `Bild ${byContent.size + 1}.${extension}`;
      file = newEmbeddedFile(name, bytes);
      byContent.set(hash, file);
    }
    stored.set(fileId, file.id);
  }
  return { status: "ok", files: [...byContent.values()], stored };
}
