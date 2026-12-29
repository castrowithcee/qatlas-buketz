import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { LogControl } from "./log-view";

/**
 * A long list that hangs on its end and draws only what is in sight, see log-view.ts. A row that has
 * the focus stays drawn wherever the list is scrolled to, as do those in `kept`.
 */
export function MessageLog({
  view,
  rows,
  isComplete,
  label,
  kept,
  isFromTop = false,
  top,
  children,
}: {
  view: LogControl;
  /** The keys of the rows. */
  rows: readonly string[];
  /** Whether nothing comes after them. */
  isComplete: boolean;
  label: string;
  kept: readonly (string | null)[];
  /** A list shorter than the window stands at its upper end. */
  isFromTop?: boolean;
  /** Above the rows. */
  top: ReactNode;
  children: (index: number) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const { key, above, below } = useSyncExternalStore(
    view.subscribe,
    view.snapshot,
    view.snapshot,
  );

  const settle = useRef(() => {});
  useLayoutEffect(() => {
    settle.current = () => view.settle(box.current!, rows, isComplete);
    // The focus went with its row, which is not held any more.
    if (
      focused !== null &&
      !rows.includes(focused) &&
      document.activeElement === document.body
    ) {
      box.current!.focus({ preventScroll: true });
    }
    settle.current();
  });
  useEffect(() => {
    const observer = new ResizeObserver(() => settle.current());
    observer.observe(box.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, []);

  const index = key === null ? -1 : rows.lastIndexOf(key);
  const middle = index < 0 ? rows.length - 1 : index;
  const from = Math.max(0, middle - above);
  const to = Math.min(rows.length - 1, middle + below);
  const drawn = new Set<number>();
  for (let i = from; i <= to; i++) drawn.add(i);
  for (const one of [...kept, focused]) {
    const at = one === null ? -1 : rows.lastIndexOf(one);
    if (at >= 0) drawn.add(at);
  }
  const parts: ReactNode[] = [];
  let next = 0;
  const gap = (until: number) => {
    if (until === next) return;
    parts.push(
      <div
        key={`gap-${parts.length === 0 ? "top" : rows[next - 1]}`}
        aria-hidden="true"
        style={{ height: view.heightOf(rows, next, until) }}
      />,
    );
  };
  for (const at of [...drawn].sort((a, b) => a - b)) {
    gap(at);
    parts.push(
      <div
        key={rows[at]}
        data-row={rows[at]}
        // Nothing sticks out of it, so that its height is all of it.
        className="flow-root"
      >
        {children(at)}
      </div>,
    );
    next = at + 1;
  }
  gap(rows.length);

  return (
    <div
      ref={box}
      // New messages are said elsewhere, or every older one would be read out as it is drawn.
      role="log"
      aria-live="off"
      aria-label={label}
      tabIndex={0}
      data-chat-log
      onScroll={view.scrolled}
      onFocus={(event) =>
        setFocused(
          event.target.closest<HTMLElement>("[data-row]")?.dataset.row ?? null,
        )
      }
      onBlur={(event) => {
        // The window itself may have lost it, and gives it back to the same place.
        if (!event.currentTarget.contains(document.activeElement)) {
          setFocused(null);
        }
      }}
      // From below, so that the browser counts the position from the end. The correction in log-view.ts replaces its own.
      className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto overscroll-contain px-4 [overflow-anchor:none] focus-visible:-outline-offset-2 md:px-[1.375rem]"
    >
      <div
        ref={content}
        className={`w-full shrink-0 pt-2 pb-2.5 ${isFromTop ? "mb-auto" : ""}`}
      >
        {top}
        {parts}
      </div>
    </div>
  );
}
