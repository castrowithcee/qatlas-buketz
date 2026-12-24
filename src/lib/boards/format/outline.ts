/** A sparse overview of a board for agents: what is there, what it says and what is connected. */

import { bindingOf, fileOf, type BoardElement, type Fields } from "./element";

export interface OutlineElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Of a text, the label of a shape or the name of a frame. */
  text?: string;
  from?: string;
  to?: string;
  frame?: string;
  link?: string;
  file?: string;
}

const textOf = (element: Fields) => {
  const words = element.originalText ?? element.text ?? element.name;
  return typeof words === "string" && words ? words : undefined;
};

/** Takes the elements as they are shown. The label of a shape appears as its text, not on its own. */
export function outlineOf(elements: readonly BoardElement[]): OutlineElement[] {
  const byId = new Map(elements.map((element) => [element.id, element]));
  const isLabel = ({ type, containerId }: BoardElement) =>
    type === "text" && byId.has(containerId as string);
  const labels = new Map(
    elements
      .filter(isLabel)
      .map((label) => [label.containerId as string, textOf(label)]),
  );
  const round = (value: unknown) =>
    typeof value === "number" ? Math.round(value) : 0;
  return elements
    .filter((element) => !isLabel(element))
    .map((element) => {
      const { id, type, frameId, link } = element;
      const more = {
        text: labels.get(id) ?? textOf(element),
        from: bindingOf(element, "startBinding"),
        to: bindingOf(element, "endBinding"),
        frame: typeof frameId === "string" ? frameId : undefined,
        link: typeof link === "string" && link ? link : undefined,
        file: fileOf(element),
      };
      return {
        id,
        type,
        x: round(element.x),
        y: round(element.y),
        width: round(element.width),
        height: round(element.height),
        ...Object.fromEntries(
          Object.entries(more).filter(([, value]) => value !== undefined),
        ),
      };
    });
}
