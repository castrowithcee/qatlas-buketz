import { MAX_SIGN_IN_PICTURE_BYTES } from "@/lib/apps/format/sign-in";
import {
  isSymbolImageType,
  SYMBOL_IMAGE_MAX_BYTES,
  SYMBOL_IMAGE_TYPES,
  type SymbolImageType,
} from "@/lib/symbols/rules";

/**
 * Makes the image of a symbol out of any image the browser can show: all of it on a white square, no
 * larger than it is needed. The server takes it as it comes, so an SVG only leaves as pixels. The picture behind the
 * sign-in of an app is made the same way.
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

async function encode(
  canvas: HTMLCanvasElement,
  encodings: [type: string, quality?: number][],
  maxBytes: number,
): Promise<Blob> {
  for (const [type, quality] of encodings) {
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, type, quality),
    );
    // A browser that cannot write a type gives a PNG instead.
    if (blob && isSymbolImageType(blob.type) && blob.size <= maxBytes) {
      return blob;
    }
  }
  throw new SymbolImageError(
    "Das Bild lässt sich nicht klein genug machen. Wähle ein anderes.",
  );
}

/** How large the canvas is and where the image goes on it. */
type Drawn = {
  canvas: { width: number; height: number };
  x: number;
  y: number;
  width: number;
  height: number;
};

async function redraw(
  file: File,
  fit: (width: number, height: number, isVector: boolean) => Drawn,
  encodings: [type: string, quality?: number][],
  maxBytes: number,
): Promise<Blob> {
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
    const at = fit(
      image.naturalWidth || EDGE,
      image.naturalHeight || EDGE,
      isVector,
    );
    const canvas = document.createElement("canvas");
    canvas.width = at.canvas.width;
    canvas.height = at.canvas.height;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image, at.x, at.y, at.width, at.height);
    return await encode(canvas, encodings, maxBytes);
  } catch (error) {
    // Such as an SVG with parts that a browser does not hand out as pixels.
    throw error instanceof SymbolImageError
      ? error
      : new SymbolImageError(UNREADABLE);
  } finally {
    URL.revokeObjectURL(address);
  }
}

export const toSymbolImage = (file: File): Promise<Blob> =>
  redraw(
    file,
    (...size) => {
      const { edge, ...at } = fitSquare(...size);
      return { ...at, canvas: { width: edge, height: edge } };
    },
    ENCODINGS,
    SYMBOL_IMAGE_MAX_BYTES,
  );

/** What the picture behind a sign-in has to fill, and the longest side that is kept of it. */
const SCREEN = { width: 1920, height: 1200 };
const MAX_SIDE = 2400;

/**
 * As small as it can be and still fill a screen, and only the middle of one that is much longer than that: nothing else
 * of it would ever be seen.
 */
export function fitScreen(
  width: number,
  height: number,
  isVector: boolean,
): Drawn {
  const filling = Math.max(SCREEN.width / width, SCREEN.height / height);
  const scale = isVector ? filling : Math.min(1, filling);
  const [w, h] = [width, height].map((side) =>
    Math.max(1, Math.round(side * scale)),
  ) as [number, number];
  const canvas = {
    width: Math.min(w, MAX_SIDE),
    height: Math.min(h, MAX_SIDE),
  };
  return {
    canvas,
    x: Math.round((canvas.width - w) / 2),
    y: Math.round((canvas.height - h) / 2),
    width: w,
    height: h,
  };
}

/** The picture behind the sign-in of an app, as a file of its own for the base. */
export async function toSignInPicture(file: File): Promise<File> {
  const picture = await redraw(
    file,
    fitScreen,
    [
      ["image/webp", 0.85],
      ["image/jpeg", 0.85],
      ["image/jpeg", 0.6],
      ["image/jpeg", 0.35],
    ],
    MAX_SIGN_IN_PICTURE_BYTES,
  );
  const type = picture.type as SymbolImageType;
  const name = file.name.replace(/\.[^.]*$/, "") || "Anmeldeseite";
  return new File([picture], `${name}.${SYMBOL_IMAGE_TYPES[type]}`, { type });
}
