/** The board while one call of an agent changes it: labels, bound arrows and what moves along with a shape. */

import { complete, DEFAULT_FONT_SIZE, LINE_HEIGHT } from "./defaults";
import type { Values } from "./draw-input";
import {
  bindingOf,
  withoutEditorFields,
  type BoardElement,
  type Fields,
} from "./element";
import {
  BINDING_GAP,
  centerOf,
  edgeOf,
  numberOf,
  pointsOf,
  rotate,
  type Point,
} from "./geometry";

export type DrawError =
  | "invalid_input"
  | "too_many_elements"
  | "board_too_large"
  | "unknown_element"
  | "duplicate_ref"
  | "invalid_element";

export class Refused extends Error {
  constructor(
    readonly error: DrawError,
    readonly at?: string,
  ) {
    super(error);
  }
}

export const isLinear = ({ type }: { type: string }) =>
  type === "arrow" || type === "line";

/** Estimated, the editor measures anew when somebody changes the text. */
function measure(text: string, fontSize: number) {
  const lines = text.split("\n");
  const longest = Math.max(...lines.map((line) => [...line].length));
  return {
    width: Math.ceil(longest * fontSize * 0.55),
    height: Math.ceil(lines.length * fontSize * LINE_HEIGHT),
  };
}

const textFields = (text: string, fontSize: number) => ({
  text,
  originalText: text,
  ...measure(text, fontSize),
});

const ROUNDNESS: Record<string, unknown> = {
  rectangle: { type: 3 },
  diamond: { type: 2 },
  arrow: { type: 2 },
  line: { type: 2 },
};

/** What of the input is stored under the same name. */
const STYLE = [
  "angle",
  "link",
  "strokeColor",
  "backgroundColor",
  "fillStyle",
  "strokeWidth",
  "strokeStyle",
  "roughness",
  "opacity",
] as const;

const picked = (values: Fields, names: readonly string[]): Fields =>
  Object.fromEntries(
    names
      .filter((name) => values[name] !== undefined)
      .map((name) => [name, values[name]]),
  );

/** The board while the call changes it. */
export class Draft {
  readonly elements: Map<string, BoardElement>;
  readonly refs = new Map<string, string>();
  /** New elements, from back to front. */
  readonly added: string[] = [];

  constructor(
    shown: readonly BoardElement[],
    private readonly newId: () => string,
  ) {
    this.elements = new Map(
      shown.map((element) => [
        element.id,
        withoutEditorFields(element) as BoardElement,
      ]),
    );
  }

  element(name: string): BoardElement {
    const found = this.elements.get(this.refs.get(name) ?? name);
    if (!found) throw new Refused("unknown_element", name);
    return found;
  }

  set(id: string, set: Fields) {
    this.elements.set(id, { ...this.elements.get(id)!, ...set });
  }

  create(element: Fields & { type: string }, id = this.newId()) {
    this.elements.set(
      id,
      complete({
        seed: Math.floor(Math.random() * 2 ** 31),
        roundness: ROUNDNESS[element.type] ?? null,
        ...element,
        id,
      } as BoardElement),
    );
  }

  labelOf(id: string): BoardElement | undefined {
    return [...this.elements.values()].find(
      (element) => element.type === "text" && element.containerId === id,
    );
  }

  arrowsAt(ids: ReadonlySet<string>): BoardElement[] {
    return [...this.elements.values()].filter(
      (element) =>
        isLinear(element) &&
        (ids.has(bindingOf(element, "startBinding")!) ||
          ids.has(bindingOf(element, "endBinding")!)),
    );
  }

  remove(name: string) {
    const { id } = this.element(name);
    const label = this.labelOf(id);
    this.elements.delete(id);
    if (label) this.elements.delete(label.id);
    for (const element of [...this.elements.values()]) {
      for (const end of ["startBinding", "endBinding"] as const) {
        if (bindingOf(element, end) === id) {
          this.set(element.id, { [end]: null });
        }
      }
      if (element.frameId === id) this.set(element.id, { frameId: null });
    }
  }

  add(values: Values & { type: string }, id: string) {
    const { type, text, frame } = values;
    const linear = isLinear(values);
    if (values.from !== undefined || values.to !== undefined) {
      if (!linear) throw new Refused("invalid_input", "from");
    }
    // An end without a shape needs a place.
    if (linear && !values.from !== !values.to) {
      if (values.x === undefined) throw new Refused("invalid_input", "x");
      if (values.y === undefined) throw new Refused("invalid_input", "y");
    }
    if (values.file !== undefined && type !== "image") {
      throw new Refused("invalid_input", "file");
    }
    if (type === "image" && !values.file) {
      throw new Refused("invalid_input", "file");
    }
    if (text !== undefined && ["frame", "image", "line"].includes(type)) {
      throw new Refused("invalid_input", "text");
    }
    const style = {
      ...picked(values, STYLE),
      ...(frame && { frameId: this.element(frame).id }),
    };
    const at = { x: values.x ?? 0, y: values.y ?? 0 };
    const fontSize = values.fontSize ?? DEFAULT_FONT_SIZE;

    if (type === "text") {
      const sized = textFields(text ?? "", fontSize);
      this.create(
        {
          type,
          ...style,
          ...at,
          ...sized,
          fontSize,
          textAlign: values.textAlign ?? "left",
          ...picked(values, ["width", "height"]),
        },
        id,
      );
    } else if (linear) {
      this.create(
        {
          type,
          ...style,
          ...at,
          points: [
            [0, 0],
            [values.width ?? 100, values.height ?? 0],
          ],
          width: Math.abs(values.width ?? 100),
          height: Math.abs(values.height ?? 0),
        },
        id,
      );
      this.connect(id, values);
      this.route(id, values);
    } else {
      const words = text ? measure(text, fontSize) : { width: 0, height: 0 };
      const room = type === "diamond" ? 2 : type === "ellipse" ? 1.5 : 1;
      const [width, height] =
        type === "frame" ? [400, 300] : type === "image" ? [200, 200] : [];
      this.create(
        {
          type,
          ...style,
          ...at,
          width:
            values.width ??
            width ??
            Math.max(160, Math.ceil(words.width * room) + 40),
          height:
            values.height ??
            height ??
            Math.max(80, Math.ceil(words.height * room) + 40),
          ...(type === "frame" && { name: values.name ?? null }),
          ...(type === "image" && { customData: { file: values.file } }),
        },
        id,
      );
    }
    this.added.push(id);
    if (type !== "text" && text) this.writeLabel(id, values);
  }

  /** Binds or frees the ends a call names. */
  connect(id: string, { from, to }: Values) {
    const ends = [
      ["startBinding", from],
      ["endBinding", to],
    ] as const;
    for (const [end, name] of ends) {
      if (name === undefined) continue;
      if (name === null) {
        this.set(id, { [end]: null });
        continue;
      }
      const target = this.element(name);
      if (isLinear(target)) throw new Refused("invalid_input", name);
      this.set(id, {
        [end]: { elementId: target.id, focus: 0, gap: BINDING_GAP },
      });
    }
    const element = this.elements.get(id)!;
    const start = bindingOf(element, "startBinding");
    if (start && start === bindingOf(element, "endBinding")) {
      throw new Refused("invalid_input", "to");
    }
  }

  /** Puts the bound ends of an arrow or line to the edges of their shapes. The other points stay where they are. */
  route(id: string, given: Values = {}) {
    const element = this.elements.get(id)!;
    const x = numberOf(element.x);
    const y = numberOf(element.y);
    let points = pointsOf(element).map(([px, py]): Point => [x + px, y + py]);
    if (points.length < 2) points = [points[0] ?? [x, y], [x + 100, y]];
    const angle = numberOf(element.angle);
    if (angle !== 0) {
      const xs = points.map(([px]) => px);
      const ys = points.map(([, py]) => py);
      const center: Point = [
        (Math.min(...xs) + Math.max(...xs)) / 2,
        (Math.min(...ys) + Math.max(...ys)) / 2,
      ];
      points = points.map((point) => rotate(point, center, angle));
    }
    const last = points.length - 1;
    const target = (end: "startBinding" | "endBinding") =>
      this.elements.get(bindingOf(element, end)!);
    const [start, end] = [target("startBinding"), target("endBinding")];
    // With one end bound, a new element takes the given place for the other one.
    if (given.from && !given.to && given.x !== undefined) {
      points[last] = [given.x, given.y ?? 0];
    }
    const towardsStart =
      last > 1 ? points[1]! : end ? centerOf(end) : points[last]!;
    const towardsEnd =
      last > 1 ? points[last - 1]! : start ? centerOf(start) : points[0]!;
    if (start) points[0] = edgeOf(start, towardsStart);
    if (end) points[last] = edgeOf(end, towardsEnd);

    const round = (value: number) => Math.round(value * 100) / 100;
    const [ox, oy] = points[0]!;
    const relative = points.map(([px, py]) => [round(px - ox), round(py - oy)]);
    const span = (axis: 0 | 1) =>
      Math.max(...relative.map((point) => point[axis]!)) -
      Math.min(...relative.map((point) => point[axis]!));
    this.set(id, {
      x: round(ox),
      y: round(oy),
      points: relative,
      width: round(span(0)),
      height: round(span(1)),
      angle: 0,
    });
  }

  /** Makes, changes or removes the text of a shape or arrow and keeps it in the middle. */
  writeLabel(id: string, { text, fontSize, textAlign }: Values) {
    const container = this.elements.get(id)!;
    const label = this.labelOf(id);
    if (text === "") {
      if (label) this.elements.delete(label.id);
      return;
    }
    const words = text ?? (label?.originalText as string | undefined);
    if (words === undefined) return;
    const size = fontSize ?? numberOf(label?.fontSize, DEFAULT_FONT_SIZE);
    const isNewSize = !label || text !== undefined || fontSize !== undefined;
    const sized = isNewSize
      ? textFields(words, size)
      : { width: numberOf(label.width), height: numberOf(label.height) };
    let [cx, cy] = centerOf(container);
    if (isLinear(container)) {
      const points = pointsOf(container);
      const a = points[Math.floor((points.length - 1) / 2)] ?? [0, 0];
      const b = points[Math.ceil((points.length - 1) / 2)] ?? a;
      cx = numberOf(container.x) + (a[0] + b[0]) / 2;
      cy = numberOf(container.y) + (a[1] + b[1]) / 2;
    }
    const set = {
      ...sized,
      fontSize: size,
      x: Math.round(cx - sized.width / 2),
      y: Math.round(cy - sized.height / 2),
      ...(textAlign && { textAlign }),
    };
    if (label) return this.set(label.id, set);
    const newId = this.newId();
    this.create(
      {
        type: "text",
        textAlign: "center",
        verticalAlign: "middle",
        containerId: id,
        frameId: container.frameId ?? null,
        ...set,
      },
      newId,
    );
    this.added.push(newId);
  }

  change({ id: name, ...values }: Values & { id: string }) {
    const element = this.element(name);
    const { id, type } = element;
    const linear = isLinear(element);
    const wrong = (field: keyof Values) => {
      if (values[field] !== undefined)
        throw new Refused("invalid_input", field);
    };
    if (!linear) {
      wrong("from");
      wrong("to");
    }
    if (type !== "image") wrong("file");
    if (type !== "frame") wrong("name");
    if (["frame", "image", "line", "freedraw"].includes(type)) wrong("text");

    const { text, fontSize, textAlign, frame, file } = values;
    this.set(id, {
      ...picked(values, [...STYLE, "x", "y", "width", "height", "name"]),
      ...(frame !== undefined && {
        frameId: frame === null ? null : this.element(frame).id,
      }),
      ...(file && {
        customData: { ...(element.customData as Fields | null), file },
      }),
    });

    if (type === "text") {
      const size = fontSize ?? numberOf(element.fontSize, DEFAULT_FONT_SIZE);
      const words = text ?? String(element.originalText ?? element.text ?? "");
      const sized =
        text !== undefined || fontSize !== undefined
          ? textFields(words, size)
          : {};
      this.set(id, {
        ...sized,
        ...(fontSize !== undefined && { fontSize }),
        ...(textAlign && { textAlign }),
        ...picked(values, ["width", "height"]),
      });
      return;
    }
    if (linear) {
      if (values.width !== undefined || values.height !== undefined) {
        this.set(id, {
          points: [
            [0, 0],
            [
              values.width ?? numberOf(element.width),
              values.height ?? numberOf(element.height),
            ],
          ],
        });
      }
      this.connect(id, values);
    }
    const moved = (["x", "y", "width", "height", "angle"] as const).some(
      (field) => values[field] !== undefined,
    );
    const rerouted =
      linear && (moved || values.from !== undefined || values.to !== undefined);
    if (rerouted) this.route(id);
    if (!linear && moved) {
      for (const arrow of this.arrowsAt(new Set([id]))) {
        this.route(arrow.id);
        this.writeLabel(arrow.id, {});
      }
    }
    const touchesLabel =
      text !== undefined || fontSize !== undefined || textAlign !== undefined;
    if (moved || rerouted || touchesLabel) this.writeLabel(id, values);
  }
}
