import { createStore, type Store } from "./store";

/**
 * Which rows of a long list are drawn, and what the person looks at. The list hangs on its end: the
 * browser counts the position from there, so that whatever comes or grows above moves nothing.
 * Below, the position is corrected by as much as it changed, before anything is painted. All of it
 * goes by the heights of the rows, measured ones or, until they have been drawn, guessed ones.
 */
export type LogView = {
  /** Drawn is this row with so many above and below it. Null: the last one. */
  key: string | null;
  above: number;
  below: number;
  /** Whether the end of the list is in sight. */
  isAtEnd: boolean;
  /** Whether it is more than a window away. */
  isFar: boolean;
  /** The row that somebody was led to. */
  lit: string | null;
};

export type Look = {
  /** Whether the upper or lower end of what is held comes close. */
  isNearTop: boolean;
  isNearBottom: boolean;
  /** The row in the middle of the window. */
  middle: string;
  /** The last row whose lower edge is in sight. */
  whole: string | null;
};

type Goal = "end" | { key: string; at: "top" | "center"; isLit?: boolean };

const GUESS = 52;
/** Drawn around the window, and how near its edge may come before there are more. */
const AHEAD = 1_200;
const AHEAD_MIN = 400;
const LOAD_AHEAD = 1_000;
const AT_END = 8;
const LIT_MS = 3_000;

export type LogControl = Store<LogView> & {
  /** After everything that changed the list or the size of something in it. */
  settle: (
    box: HTMLElement,
    rows: readonly string[],
    isComplete: boolean,
  ) => void;
  scrolled: () => void;
  /** Leads somewhere, as soon as it is there. Before the first time nothing counts as looked at. */
  go: (goal: Goal) => void;
  /** Gives up what `go` still waits for. */
  stay: () => void;
  hasBegun: () => boolean;
  /** Tells it all again. */
  look: () => void;
  listen: (listener: (look: Look) => void) => () => void;
  /** The height of rows that are not drawn, from one index up to another. */
  heightOf: (rows: readonly string[], from: number, to: number) => number;
};

export function createLogView(): LogControl {
  const store = createStore<LogView>({
    key: null,
    above: 30,
    below: 30,
    isAtEnd: true,
    isFar: false,
    lit: null,
  });
  const heights = new Map<string, number>();
  let box: HTMLElement | null = null;
  let rows: readonly string[] = [];
  /** Whether the list ends with its last row. Otherwise there is more to come. */
  let isComplete = false;
  /**
   * The last row in sight, and how far its lower edge was from the end. Not the first one: scrolling
   * up, that is often drawn only now, and the correction would move what has been in sight before.
   */
  let anchor: { key: string; distance: number } | null = null;
  let isStuck = false;
  let goal: Goal | null = null;
  let hasBegun = false;
  let listener: ((look: Look) => void) | null = null;
  let unlight: ReturnType<typeof setTimeout> | undefined;

  const height = (key: string) => heights.get(key) ?? GUESS;
  const sum = (from: number, to: number) => {
    let all = 0;
    for (let i = from; i < to; i++) all += height(rows[i]!);
    return all;
  };
  /** From the lower edge of a row to the end. */
  const distance = (key: string) => {
    const index = rows.lastIndexOf(key);
    return index < 0 ? null : sum(index + 1, rows.length);
  };
  const scrollTo = (fromEnd: number) => {
    box!.scrollTop = -Math.max(0, fromEnd);
  };

  function reach({ key, at }: Exclude<Goal, "end">): boolean {
    const below = distance(key);
    if (below === null) return false;
    const room = box!.clientHeight;
    const own = height(key);
    const top = below + own;
    scrollTo(
      at === "top" || own > room ? top - room + 24 : top - (own + room) / 2,
    );
    return true;
  }

  /** Draws what the window shows by now. Returns what there is to tell, null when it has to be drawn first. */
  function fit(): Look | null {
    if (!box || rows.length === 0) return null;
    const bottom = Math.max(0, -box.scrollTop);
    const top = bottom + box.clientHeight;
    const drawn = { first: rows.length - 1, last: -1 };
    const least = { ...drawn };
    let first = rows.length - 1;
    let middle = first;
    let whole: string | null = null;
    let end = 0;
    let last = -1;
    let anchorAt = 0;
    for (let i = rows.length - 1; i >= 0; i--) {
      const start = end + height(rows[i]!);
      const isWithin = (ahead: number) =>
        start > bottom - ahead && end < top + ahead;
      for (const [part, ahead] of [
        [drawn, AHEAD],
        [least, AHEAD_MIN],
      ] as const) {
        if (!isWithin(ahead)) continue;
        part.first = i;
        if (part.last < 0) part.last = i;
      }
      if (isWithin(0)) {
        first = i;
        if (last < 0) {
          last = i;
          anchorAt = end;
        }
        if (end <= (bottom + top) / 2) middle = i;
        if (whole === null && end >= bottom - 4) whole = rows[i]!;
      }
      end = start;
    }
    anchor = last < 0 ? null : { key: rows[last]!, distance: anchorAt };
    isStuck = isComplete && bottom < AT_END;
    const now = store.snapshot();
    const at = now.key === null ? rows.length - 1 : rows.lastIndexOf(now.key);
    const isDrawn =
      at >= 0 &&
      at - now.above <= least.first &&
      at + now.below >= least.last &&
      // Not much more than needed either.
      now.above + now.below <= 2 * (drawn.last - drawn.first) + 60;
    const next: LogView = {
      ...now,
      ...(!isDrawn && {
        key: rows[first]!,
        above: Math.max(0, first - drawn.first),
        below: Math.max(0, drawn.last - first),
      }),
      isAtEnd: isStuck,
      isFar: !isComplete || bottom > box.clientHeight,
    };
    if (!isDrawn || next.isAtEnd !== now.isAtEnd || next.isFar !== now.isFar) {
      store.set(next);
    }
    if (!isDrawn) return null;
    return {
      isNearTop: end - top < LOAD_AHEAD,
      isNearBottom: bottom < LOAD_AHEAD,
      middle: rows[middle]!,
      whole,
    };
  }

  const tell = (look: Look | null) => {
    if (look && hasBegun) listener?.(look);
  };

  function settle() {
    if (!box) return;
    for (const row of box.querySelectorAll<HTMLElement>("[data-row]")) {
      const { height } = row.getBoundingClientRect();
      if (height > 0) heights.set(row.dataset.row!, height);
    }
    const isReached =
      goal === "end" ? isComplete : goal !== null && reach(goal);
    if (goal === "end" && isReached) scrollTo(0);
    if (!isReached) {
      const now = anchor && distance(anchor.key);
      // Somebody may have scrolled away already, which the browser tells only with the next frame.
      if (isStuck && isComplete && -box.scrollTop < AT_END) scrollTo(0);
      else if (now !== null && Math.abs(now - anchor!.distance) > 0.5) {
        scrollTo(-box.scrollTop + now - anchor!.distance);
      }
    }
    const look = fit();
    // Until the rows there are drawn, their heights are only guessed.
    if (isReached && look) goal = null;
    tell(look);
  }

  function light(key: string) {
    clearTimeout(unlight);
    store.set({ ...store.snapshot(), lit: key });
    unlight = setTimeout(
      () => store.set({ ...store.snapshot(), lit: null }),
      LIT_MS,
    );
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    settle(now, keys, complete) {
      box = now;
      // What was at the end is not any more when there is something behind it.
      if (!complete) isStuck = false;
      rows = keys;
      isComplete = complete;
      settle();
    },
    scrolled: () => tell(fit()),
    go(next) {
      goal = next;
      hasBegun = true;
      if (next !== "end" && next.isLit) light(next.key);
      settle();
    },
    stay() {
      goal = null;
    },
    hasBegun: () => hasBegun,
    look: () => tell(fit()),
    listen(next) {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    heightOf(keys, from, to) {
      let all = 0;
      for (let i = from; i < to; i++) all += height(keys[i]!);
      return all;
    },
  };
}
