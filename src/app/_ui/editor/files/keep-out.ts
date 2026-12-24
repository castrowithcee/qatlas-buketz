import type { DragEvent } from "react";

/** A file that is dropped where none can be attached must not make the browser open it. */
const refuse = (event: DragEvent) => {
  if (event.dataTransfer.types.includes("Files")) event.preventDefault();
};

export const keepFilesOut = { onDragOver: refuse, onDrop: refuse };
