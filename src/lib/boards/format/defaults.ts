/** The values an element has when nobody chose others, the same as in the editor. */

import type { BoardElement, Fields } from "./element";

export const DEFAULT_STROKE = "#1e1e1e";
export const DEFAULT_FONT_SIZE = 20;
export const LINE_HEIGHT = 1.25;

const COMMON: Fields = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  angle: 0,
  strokeColor: DEFAULT_STROKE,
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  groupIds: [],
  frameId: null,
  roundness: null,
  seed: 1,
  link: null,
  locked: false,
};

const LINEAR: Fields = {
  points: [
    [0, 0],
    [0, 0],
  ],
  startBinding: null,
  endBinding: null,
  startArrowhead: null,
  endArrowhead: null,
};

const OF_TYPE: ReadonlyMap<string, Fields> = new Map([
  [
    "text",
    {
      text: "",
      fontSize: DEFAULT_FONT_SIZE,
      fontFamily: 5,
      textAlign: "left",
      verticalAlign: "top",
      containerId: null,
      autoResize: true,
      lineHeight: LINE_HEIGHT,
    },
  ],
  ["line", LINEAR],
  ["arrow", { ...LINEAR, endArrowhead: "arrow", elbowed: false }],
  ["freedraw", { points: [], pressures: [], simulatePressure: true }],
  ["frame", { name: null }],
  ["image", { status: "saved", scale: [1, 1], crop: null }],
]);

/** The element with every field an editor expects. */
export function complete(element: BoardElement): BoardElement {
  const all = { ...COMMON, ...OF_TYPE.get(element.type), ...element };
  if (element.type === "text" && !("originalText" in element)) {
    all.originalText = all.text;
  }
  return all as BoardElement;
}
