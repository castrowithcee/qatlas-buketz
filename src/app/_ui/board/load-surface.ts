import type { ComponentType } from "react";
import type { BoardSurfaceProps } from "./board-editor";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string;
  }
}

/** The one way to the drawing surface. It is large, so only an open board loads it, and only in the browser. */
export async function loadSurface(): Promise<ComponentType<BoardSurfaceProps>> {
  // Read when the package is loaded. See next.config.ts for what is there.
  window.EXCALIDRAW_ASSET_PATH = "/excalidraw/";
  return (await import("./excalidraw-adapter")).ExcalidrawSurface;
}
