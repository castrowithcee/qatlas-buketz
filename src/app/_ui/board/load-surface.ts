import type { ComponentType } from "react";
import type { BoardSurfaceProps } from "./board-editor";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

const FOREIGN_SOURCE = /, url\(https:\/\/esm\.sh\/[^)]*\) format\('woff2'\)/;

let isKept = false;

/**
 * The package adds an address of somebody else to each of its fonts. The policy of the app forbids it, but the browser
 * would report each of them. It cannot be set, so it is taken out where a font is made.
 */
function keepFontsHome() {
  if (isKept) return;
  isKept = true;
  const { FontFace } = window;
  window.FontFace = class OwnFontFace extends FontFace {
    constructor(
      family: string,
      source: string | BufferSource,
      descriptors?: FontFaceDescriptors,
    ) {
      const own =
        typeof source === "string"
          ? source.replace(FOREIGN_SOURCE, "")
          : source;
      super(family, own, descriptors);
    }
  };
}

/** Before the package is loaded, which reads this then. See next.config.ts for what is there. */
function prepare() {
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";
  keepFontsHome();
}

/** The one way to the drawing surface. It is large, so only an open board loads it, and only in the browser. */
export async function loadSurface(): Promise<ComponentType<BoardSurfaceProps>> {
  prepare();
  return (await import("./excalidraw-adapter")).ExcalidrawSurface;
}

/** A content as of an `.excalidraw` file, from outside or from the API. */
export type BoardFileContent = {
  elements: unknown[];
  appState?: { viewBackgroundColor?: unknown };
  files?: Record<string, { dataURL?: unknown } | undefined>;
};

/**
 * Draws such a content as a PNG, which needs the same package. `side` limits the longer one, `addressOf` tells where an
 * image is when it is not in the storage of the app.
 */
export async function loadPicture(): Promise<
  (
    content: BoardFileContent,
    side?: number,
    addressOf?: (fileId: string) => string | null,
  ) => Promise<Blob>
> {
  prepare();
  return (await import("./excalidraw-adapter")).drawPicture;
}
