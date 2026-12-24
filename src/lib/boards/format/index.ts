/** The format of a board, without database, API or service. */

export {
  BoardCopy,
  BoardDocument,
  BoardStateError,
  type JoinResult,
} from "./document";
export { draw, drawSchema, type DrawInput, type DrawResult } from "./draw";
export {
  fileOf,
  isElementId,
  parseElement,
  type BoardElement,
  type ElementResult,
  type Patch,
} from "./element";
export {
  DEFAULT_APP_STATE,
  readExcalidraw,
  withFiles,
  writeExcalidraw,
  type BoardAppState,
  type EmbeddedImage,
  type FileProblem,
  type FileResult,
} from "./file";
export * from "./limits";
export { outlineOf, type OutlineElement } from "./outline";
export { renderSvg, type SvgOptions } from "./svg";
export { BoardView, viewOf } from "./view";
