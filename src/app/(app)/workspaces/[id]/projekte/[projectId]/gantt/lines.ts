/** The line from what a task waits for to the task, in pixels of the chart. */

export type Point = { x: number; y: number };

/** How far a line goes on beside a bar before it turns. */
const OUT = 7;
const HEAD = 2;

/**
 * From the end of one bar to the begin of another, in right angles. Where the other one begins too
 * early for that, it goes between the rows and comes in from the left.
 */
export function linePath(from: Point, to: Point, rowHeight: number): string {
  const out = from.x + OUT;
  const end = `H${to.x - HEAD}`;
  if (to.x - from.x > 2 * OUT) {
    return `M${from.x} ${from.y}H${out}V${to.y}${end}`;
  }
  const between = from.y + (to.y < from.y ? -1 : 1) * (rowHeight / 2);
  return `M${from.x} ${from.y}H${out}V${between}H${to.x - OUT - HEAD}V${to.y}${end}`;
}
