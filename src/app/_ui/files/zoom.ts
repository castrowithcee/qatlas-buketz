/** How far a picture is enlarged and moved from the middle of its box. */
export type View = { scale: number; x: number; y: number };
type Point = { x: number; y: number };
type Box = { width: number; height: number };

export const MAX_SCALE = 8;
export const WHOLE: View = { scale: 1, x: 0, y: 0 };

const within = (value: number, limit: number) =>
  Math.min(Math.max(value, -limit), limit) || 0;

/** Moved by so much, but never so far that the box shows ground beside an enlarged picture. */
export const pan = ({ scale, x, y }: View, by: Point, box: Box): View => ({
  scale,
  x: within(x + by.x, (box.width * (scale - 1)) / 2),
  y: within(y + by.y, (box.height * (scale - 1)) / 2),
});

/** Enlarged by a factor around a point, given from the middle of the box, which stays put. */
export function zoom(view: View, factor: number, at: Point, box: Box): View {
  const scale = Math.min(Math.max(view.scale * factor, 1), MAX_SCALE);
  const ratio = scale / view.scale;
  return pan(
    {
      scale,
      x: at.x - (at.x - view.x) * ratio,
      y: at.y - (at.y - view.y) * ratio,
    },
    { x: 0, y: 0 },
    box,
  );
}
