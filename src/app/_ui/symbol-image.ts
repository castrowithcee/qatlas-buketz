import { isSymbolImageType, SYMBOL_IMAGE_MAX_BYTES } from "@/lib/symbols/rules";

/**
 * Makes the image of a symbol out of any image the browser can show: all of it on a white square, no
 * larger than it is needed. The server takes it as it comes, so an SVG only leaves as pixels.
 */

const EDGE = 256;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Tried in this order until one is small enough. Photos may need the later ones. */
const ENCODINGS: [type: string, quality?: number][] = [
  ["image/png"],
  ["image/webp", 0.9],
  ["image/jpeg", 0.85],
  ["image/jpeg", 0.6],
];

/** Its message is for the person. */
export class SymbolImageError extends Error {}

const UNREADABLE =
  "Dieses Bild lässt sich nicht lesen. Wähle eine Datei im Format PNG, JPEG, WebP oder SVG.";

/** Where an image goes on the square that is as large as its longer side, at most EDGE. */
export function fitSquare(width: number, height: number, isVector: boolean) {
  const longer = Math.max(width, height);
  // Pixels are not blown up, shapes stay sharp in any size.
  const edge = isVector ? EDGE : Math.min(EDGE, longer);
  const scale = edge / longer;
  const [w, h] = [width, height].map((side) =>
    Math.max(1, Math.round(side * scale)),
  ) as [number, number];
  return {
    edge,
    x: Math.round((edge - w) / 2),
    y: Math.round((edge - h) / 2),
    width: w,
    height: h,
  };
}

/** In an <img>, where an SVG runs no script and loads nothing. */
async function load(address: string): Promise<HTMLImageElement> {
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new SymbolImageError(UNREADABLE));
    image.src = address;
  });
  return image;
}

async function encode(canvas: HTMLCanvasElement): Promise<Blob> {
  for (const [type, quality] of ENCODINGS) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, quality),
    );
    // A browser that cannot write a type gives a PNG instead.
    if (
      blob &&
      isSymbolImageType(blob.type) &&
      blob.size <= SYMBOL_IMAGE_MAX_BYTES
    ) {
      return blob;
    }
  }
  throw new SymbolImageError(
    "Das Bild lässt sich nicht klein genug machen. Wähle ein anderes.",
  );
}

export async function toSymbolImage(file: File): Promise<Blob> {
  if (file.size > MAX_FILE_BYTES) {
    throw new SymbolImageError(
      "Das Bild ist größer als 20 MB. Wähle ein kleineres.",
    );
  }
  const isVector = file.type === "image/svg+xml" || /\.svg$/i.test(file.name);
  const address = URL.createObjectURL(
    // Without its type a browser does not take it for an image.
    isVector ? new Blob([file], { type: "image/svg+xml" }) : file,
  );
  try {
    const image = await load(address);
    // An SVG may have no size of its own.
    const at = fitSquare(
      image.naturalWidth || EDGE,
      image.naturalHeight || EDGE,
      isVector,
    );
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = at.edge;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, at.edge, at.edge);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, at.x, at.y, at.width, at.height);
    return await encode(canvas);
  } catch (error) {
    // Such as an SVG with parts that a browser does not hand out as pixels.
    throw error instanceof SymbolImageError
      ? error
      : new SymbolImageError(UNREADABLE);
  } finally {
    URL.revokeObjectURL(address);
  }
}
