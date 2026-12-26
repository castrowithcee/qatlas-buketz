/** The format of a board, without database, API or service. */

export { BoardCopy, type GuestRules, type JoinResult } from "./copy";
export { BoardDocument, BoardStateError, loadBoard } from "./document";
export {
  byId,
  compareElements,
  conflictsOf,
  patchesBetween,
  patchesOfFile,
  type BoardComparison,
  type ElementConflict,
} from "./diff";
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
  withFile,
  withFiles,
  writeExcalidraw,
  type BoardAppState,
  type EmbeddedImage,
  type FileProblem,
  type FileResult,
} from "./file";
export * from "./limits";
export {
  appStateOf,
  isColor,
  lookOf,
  MAX_GRID_SIZE,
  type BoardLook,
} from "./look";
export { compareOrder } from "./order";
export { outlineOf, type OutlineElement } from "./outline";
export { renderSvg, type SvgOptions } from "./svg";
export { BoardView, viewOf } from "./view";
