/** What the gestures of a finger share: which way it goes, how fast, and who may follow it. */

/** Below this width the app is a phone, the same as `max-md`. */
export const PHONE = "(width < 48rem)";

/** Travel before a direction counts. */
const START = 7;
/** How much more sideways than upright a movement is that does not scroll. */
const SLANT = 1.4;
/** After resting for so long before it is lifted, a finger has no speed any more. */
const REST_MS = 100;

export type Axis = "across" | "along";

/** Null while the finger has not gone far enough to tell. */
export function axisOf(dx: number, dy: number): Axis | null {
  const across = Math.abs(dx);
  const along = Math.abs(dy);
  if (across < START && along < START) return null;
  return across > SLANT * along ? "across" : "along";
}

/** Travel since the start in CSS pixels, and the speed in pixels per millisecond. */
export type Motion = { dx: number; dy: number; vx: number; vy: number };

export type Gesture = {
  move: (motion: Motion) => void;
  /** Null: it was broken off and must have no effect. */
  end: (motion: Motion | null) => void;
};

/** Where the finger came down, and the way it went from there. */
export type Beginning = {
  target: Element;
  x: number;
  y: number;
  axis: Axis;
  dx: number;
  dy: number;
};

let isTaken = false;

/**
 * A touch belongs to the first gesture that takes it, until the next press. False when another one,
 * such as a held entry, was faster.
 */
export function takeTouch(): boolean {
  if (isTaken) return false;
  isTaken = true;
  const free = (event: Event) => {
    if ("touches" in event && (event as TouchEvent).touches.length > 1) return;
    if ("isPrimary" in event && event.isPrimary === false) return;
    isTaken = false;
    window.removeEventListener("pointerdown", free, true);
    window.removeEventListener("touchstart", free, true);
  };
  window.addEventListener("pointerdown", free, true);
  window.addEventListener("touchstart", free, true);
  return true;
}

export const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Whether something around the target scrolls sideways; `back`: could still scroll to the left. */
export function scrollsSideways(target: Element, back = false): boolean {
  for (let one: Element | null = target; one; one = one.parentElement) {
    if (
      one.scrollWidth > one.clientWidth + 1 &&
      (!back || one.scrollLeft > 0) &&
      /auto|scroll/.test(getComputedStyle(one).overflowX)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Follows one finger that comes down on `on`. Once its direction is clear, `begin` answers with the
 * gesture or with null, and the touch then stays with the browser. Selected text always keeps it. A
 * second finger breaks the gesture off. With `passive` the browser may scroll meanwhile.
 */
export function followTouch(
  on: HTMLElement | Document,
  begin: (beginning: Beginning) => Gesture | null,
  passive = false,
): () => void {
  let from: { target: Element; x: number; y: number } | null = null;
  let last = { x: 0, y: 0, at: 0 };
  let motion: Motion = { dx: 0, dy: 0, vx: 0, vy: 0 };
  let gesture: Gesture | null = null;

  const finish = (isDone: boolean) => {
    from?.target.removeEventListener("touchend", onEnd);
    from?.target.removeEventListener("touchcancel", onCancel);
    from = null;
    const ended = gesture;
    gesture = null;
    ended?.end(isDone ? motion : null);
  };
  const onStart = (next: Event) => {
    const { touches, target, timeStamp } = next as TouchEvent;
    finish(false);
    if (touches.length !== 1) return;
    const { clientX: x, clientY: y } = touches[0]!;
    from = { target: target as Element, x, y };
    last = { x, y, at: timeStamp };
    motion = { dx: 0, dy: 0, vx: 0, vy: 0 };
    // A target that is taken away meanwhile still gets the end, but nothing around it does.
    from.target.addEventListener("touchend", onEnd, { passive });
    from.target.addEventListener("touchcancel", onCancel);
  };
  const onMove = (next: Event) => {
    if (!from) return;
    const { touches, timeStamp, cancelable } = next as TouchEvent;
    if (touches.length !== 1) return finish(false);
    const { clientX: x, clientY: y } = touches[0]!;
    const time = Math.max(1, timeStamp - last.at);
    motion = {
      dx: x - from.x,
      dy: y - from.y,
      vx: 0.6 * motion.vx + (0.4 * (x - last.x)) / time,
      vy: 0.6 * motion.vy + (0.4 * (y - last.y)) / time,
    };
    last = { x, y, at: timeStamp };
    if (!gesture) {
      const { dx, dy } = motion;
      const axis = axisOf(dx, dy);
      if (!axis) return;
      const isFree =
        !isTaken &&
        // The browser scrolls already.
        (passive || cancelable) &&
        (document.getSelection()?.isCollapsed ?? true);
      gesture = isFree ? begin({ ...from, axis, dx, dy }) : null;
      if (!gesture) return finish(false);
      takeTouch();
    }
    if (!passive && cancelable) next.preventDefault();
    gesture.move(motion);
  };
  const onEnd = (next: Event) => {
    if (!from) return;
    // Otherwise a click could follow.
    if (gesture && next.cancelable) next.preventDefault();
    const isLast = (next as TouchEvent).touches.length === 0;
    if (next.timeStamp - last.at > REST_MS)
      motion = { ...motion, vx: 0, vy: 0 };
    finish(isLast && from.target.isConnected);
  };
  const onCancel = () => finish(false);

  on.addEventListener("touchstart", onStart, { passive: true });
  // Before the touch begins: Safari ignores one that is added during it.
  on.addEventListener("touchmove", onMove, { passive });
  return () => {
    finish(false);
    on.removeEventListener("touchstart", onStart);
    on.removeEventListener("touchmove", onMove);
  };
}
