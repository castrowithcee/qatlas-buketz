/**
 * A board as an SVG image, drawn without a browser and without Excalidraw: clean shapes instead of hand-drawn ones.
 * Nothing in it runs or loads from elsewhere.
 */

import { isAllowedUrl } from "@/lib/pages/format/url";
import { complete } from "./defaults";
import { fileOf, type BoardElement } from "./element";
import { centerOf, numberOf, pointsOf, rotate, type Point } from "./geometry";

export interface SvgOptions {
  background?: string;
  /** The address of an image on this instance, as a path. Without one the image is a labelled box. */
  imageUrl?: (fileId: string) => string | undefined;
}

const NAMED = new Set(
  "transparent black white gray grey red green blue yellow orange purple pink brown cyan magenta".split(
    " ",
  ),
);
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

const color = (value: unknown, otherwise: string) =>
  typeof value === "string" && (HEX.test(value) || NAMED.has(value))
    ? value
    : otherwise;

const paint = (value: unknown, otherwise: string) => {
  const safe = color(value, otherwise);
  return safe === "transparent" ? "none" : safe;
};

const escape = (text: string) =>
  text
    .toWellFormed()
    // XML knows no other control characters.
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "")
    .replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

const num = (value: unknown, otherwise = 0) =>
  String(Math.round(numberOf(value, otherwise) * 100) / 100);

function tag(
  name: string,
  attributes: Record<string, string | undefined>,
  content?: string,
): string {
  const written = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${escape(value!)}"`)
    .join("");
  return content === undefined
    ? `<${name}${written}/>`
    : `<${name}${written}>${content}</${name}>`;
}

const textTag = (
  words: string,
  x: number,
  y: number,
  size: number,
  fill: string,
  anchor = "start",
) =>
  tag(
    "text",
    {
      "font-family": "sans-serif",
      "font-size": num(size),
      "text-anchor": anchor,
      fill,
      "xml:space": "preserve",
    },
    words
      .split("\n")
      .map((line, n) =>
        tag(
          "tspan",
          { x: num(x), y: num(y + size * (n * 1.25 + 1)) },
          escape(line),
        ),
      )
      .join(""),
  );

const box = (element: BoardElement) => ({
  x: num(
    Math.min(
      numberOf(element.x),
      numberOf(element.x) + numberOf(element.width),
    ),
  ),
  y: num(
    Math.min(
      numberOf(element.y),
      numberOf(element.y) + numberOf(element.height),
    ),
  ),
  width: num(Math.abs(numberOf(element.width))),
  height: num(Math.abs(numberOf(element.height))),
});

const labelledBox = (element: BoardElement, label: string) =>
  tag("rect", {
    ...box(element),
    fill: "none",
    stroke: "#868e96",
    "stroke-dasharray": "6 4",
  }) +
  textTag(
    label,
    numberOf(element.x) + 8,
    numberOf(element.y) + 4,
    14,
    "#868e96",
  );

function head(
  kind: unknown,
  tip: Point,
  from: Point,
  stroke: Record<string, string | undefined>,
): string {
  if (typeof kind !== "string" || !kind) return "";
  const angle = Math.atan2(tip[1] - from[1], tip[0] - from[0]);
  const at = (turn: number, reach: number): Point => [
    tip[0] + Math.cos(angle + turn) * reach,
    tip[1] + Math.sin(angle + turn) * reach,
  ];
  const list = (points: Point[]) =>
    points.map(([x, y]) => `${num(x)},${num(y)}`).join(" ");
  const solid = { ...stroke, "stroke-dasharray": undefined };
  if (kind.startsWith("triangle") || kind.startsWith("diamond")) {
    return tag("polygon", {
      ...solid,
      points: list([tip, at(Math.PI - 0.4, 15), at(Math.PI + 0.4, 15)]),
      fill: stroke.stroke,
    });
  }
  if (kind === "dot" || kind.startsWith("circle")) {
    return tag("circle", {
      ...solid,
      cx: num(tip[0]),
      cy: num(tip[1]),
      r: "5",
      fill: stroke.stroke,
    });
  }
  const ends =
    kind === "bar"
      ? [at(Math.PI / 2, 10), tip, at(-Math.PI / 2, 10)]
      : [at(Math.PI - 0.45, 18), tip, at(Math.PI + 0.45, 18)];
  return tag("polyline", { ...solid, points: list(ends), fill: "none" });
}

function shapeOf(element: BoardElement, options: SvgOptions): string {
  const x = numberOf(element.x);
  const y = numberOf(element.y);
  const width = numberOf(element.width);
  const height = numberOf(element.height);
  const strokeWidth = numberOf(element.strokeWidth, 2);
  const stroke = {
    stroke: paint(element.strokeColor, "#1e1e1e"),
    "stroke-width": num(strokeWidth),
    "stroke-dasharray":
      element.strokeStyle === "dashed"
        ? "8 6"
        : element.strokeStyle === "dotted"
          ? "2 4"
          : undefined,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  };
  const filled = {
    ...stroke,
    fill: paint(element.backgroundColor, "transparent"),
  };

  switch (element.type) {
    case "rectangle":
      return tag("rect", {
        ...box(element),
        ...filled,
        rx: element.roundness
          ? num(Math.min(32, Math.min(width, height) / 4))
          : undefined,
      });
    case "diamond":
      return tag("polygon", {
        ...filled,
        points: [
          [x + width / 2, y],
          [x + width, y + height / 2],
          [x + width / 2, y + height],
          [x, y + height / 2],
        ]
          .map(([px, py]) => `${num(px)},${num(py)}`)
          .join(" "),
      });
    case "ellipse":
      return tag("ellipse", {
        ...filled,
        cx: num(x + width / 2),
        cy: num(y + height / 2),
        rx: num(Math.abs(width) / 2),
        ry: num(Math.abs(height) / 2),
      });
    case "line":
    case "arrow":
    case "freedraw": {
      const points = pointsOf(element).map(([px, py]): Point => [
        x + px,
        y + py,
      ]);
      const line = tag("polyline", {
        ...filled,
        fill: element.type === "line" ? filled.fill : "none",
        points: points.map(([px, py]) => `${num(px)},${num(py)}`).join(" "),
      });
      if (element.type === "freedraw" || points.length < 2) return line;
      return (
        line +
        head(element.startArrowhead, points[0]!, points[1]!, stroke) +
        head(element.endArrowhead, points.at(-1)!, points.at(-2)!, stroke)
      );
    }
    case "text": {
      const align = element.textAlign;
      const [anchor, at] =
        align === "center"
          ? ["middle", x + width / 2]
          : align === "right"
            ? ["end", x + width]
            : ["start", x];
      return textTag(
        String(element.text ?? ""),
        at,
        y,
        numberOf(element.fontSize, 20),
        paint(element.strokeColor, "#1e1e1e"),
        anchor,
      );
    }
    case "frame":
      return (
        tag("rect", {
          ...box(element),
          fill: "none",
          stroke: "#bbb",
          "stroke-width": "2",
          rx: "8",
        }) + textTag(String(element.name ?? "Frame"), x, y - 22, 14, "#868e96")
      );
    case "image": {
      const file = fileOf(element);
      const url = file && options.imageUrl?.(file);
      // Only paths: an image never comes from another host.
      return url && url.startsWith("/") && isAllowedUrl(url)
        ? tag("image", {
            ...box(element),
            href: url,
            preserveAspectRatio: "none",
          })
        : labelledBox(element, "image");
    }
    default:
      return labelledBox(element, element.type);
  }
}

function drawn(stored: BoardElement, options: SvgOptions): string {
  const element = complete(stored);
  const angle = numberOf(element.angle);
  const [cx, cy] = centerOf(element);
  const opacity = numberOf(element.opacity, 100);
  let written = shapeOf(element, options);
  if (angle !== 0 || opacity !== 100) {
    written = tag(
      "g",
      {
        transform:
          angle !== 0
            ? `rotate(${num((angle * 180) / Math.PI)} ${num(cx)} ${num(cy)})`
            : undefined,
        opacity:
          opacity !== 100
            ? num(Math.min(100, Math.max(0, opacity)) / 100)
            : undefined,
      },
      written,
    );
  }
  return isAllowedUrl(element.link)
    ? tag("a", { href: element.link }, written)
    : written;
}

function cornersOf(element: BoardElement): Point[] {
  const x = numberOf(element.x);
  const y = numberOf(element.y);
  const points = pointsOf(element);
  const corners: Point[] = points.length
    ? points.map(([px, py]) => [x + px, y + py])
    : [
        [x, y],
        [x + numberOf(element.width), y],
        [x, y + numberOf(element.height)],
        [x + numberOf(element.width), y + numberOf(element.height)],
      ];
  if (element.type === "frame") corners.push([x, y - 24]);
  const angle = numberOf(element.angle);
  const center = centerOf(element);
  return corners.map((corner) => rotate(corner, center, angle));
}

const PADDING = 20;

/** Takes the elements as they are shown, from back to front. */
export function renderSvg(
  elements: readonly BoardElement[],
  options: SvgOptions = {},
): string {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const element of elements) {
    for (const [x, y] of cornersOf(element)) {
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (left > right) [left, top, right, bottom] = [0, 0, 60, 60];
  const width = num(right - left + 2 * PADDING);
  const height = num(bottom - top + 2 * PADDING);
  const origin = { x: num(left - PADDING), y: num(top - PADDING) };
  return tag(
    "svg",
    {
      xmlns: "http://www.w3.org/2000/svg",
      viewBox: `${origin.x} ${origin.y} ${width} ${height}`,
      width,
      height,
    },
    tag("rect", {
      ...origin,
      width,
      height,
      fill: paint(options.background, "#ffffff"),
    }) + elements.map((element) => drawn(element, options)).join(""),
  );
}
