/** Points, shapes and where an arrow meets them. */

import type { BoardElement } from "./element";

export type Point = [x: number, y: number];

/** The gap between a shape and the end of an arrow bound to it. */
export const BINDING_GAP = 5;

export const numberOf = (value: unknown, otherwise = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : otherwise;

export function centerOf(element: BoardElement): Point {
  return [
    numberOf(element.x) + numberOf(element.width) / 2,
    numberOf(element.y) + numberOf(element.height) / 2,
  ];
}

export function rotate([x, y]: Point, [cx, cy]: Point, angle: number): Point {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)];
  return [
    cx + (x - cx) * cos - (y - cy) * sin,
    cy + (x - cx) * sin + (y - cy) * cos,
  ];
}

export function pointsOf(element: BoardElement): Point[] {
  const points = Array.isArray(element.points) ? element.points : [];
  return points.map((point: unknown[]) => [
    numberOf(point?.[0]),
    numberOf(point?.[1]),
  ]);
}

/** Where the line from the middle of a shape towards a point leaves it, with the gap of a binding. */
export function edgeOf(shape: BoardElement, towards: Point): Point {
  const center = centerOf(shape);
  const angle = numberOf(shape.angle);
  const [tx, ty] = rotate(towards, center, -angle);
  const [dx, dy] = [tx - center[0], ty - center[1]];
  const length = Math.hypot(dx, dy);
  if (length === 0) return center;
  const a = Math.abs(numberOf(shape.width)) / 2 || 1;
  const b = Math.abs(numberOf(shape.height)) / 2 || 1;
  const [rx, ry] = [Math.abs(dx) / a, Math.abs(dy) / b];
  const factor =
    shape.type === "ellipse"
      ? 1 / Math.hypot(rx, ry)
      : shape.type === "diamond"
        ? 1 / (rx + ry)
        : 1 / Math.max(rx, ry);
  const reach = factor + BINDING_GAP / length;
  return rotate(
    [center[0] + dx * reach, center[1] + dy * reach],
    center,
    angle,
  );
}
