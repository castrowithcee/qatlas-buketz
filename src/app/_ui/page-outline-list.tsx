"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { useOutline } from "./page-outline-source";

const DEEPEST = 5;

/** How far each heading is indented: against the highest one, which need not be of the first level. */
export function depthsOf(headings: { level: number }[]): number[] {
  const top = Math.min(...headings.map(({ level }) => level));
  return headings.map(({ level }) => Math.min(level - top, DEEPEST));
}

/** The headings as links. The keyboard stops once in it, and the arrow keys go from one to the next. */
export function OutlineList({
  onJump,
  className = "",
}: {
  onJump: (id: string) => void;
  className?: string;
}) {
  const { headings, current } = useOutline();
  const depths = depthsOf(headings);
  const ref = useRef<HTMLUListElement>(null);
  const stop = headings.some(({ id }) => id === current)
    ? current
    : headings[0]?.id;

  // Only this list: scrollIntoView would move the page, too.
  useEffect(() => {
    const list = ref.current!;
    const entry = list.querySelector("[aria-current]");
    if (!entry) return;
    const [seen, own] = [list, entry].map((it) => it.getBoundingClientRect());
    if (own!.top < seen!.top) list.scrollTop -= seen!.top - own!.top;
    else if (own!.bottom > seen!.bottom) {
      list.scrollTop += own!.bottom - seen!.bottom;
    }
  }, [current]);

  function move(event: KeyboardEvent) {
    const links = [...ref.current!.querySelectorAll("a")];
    const at = links.indexOf(event.target as HTMLAnchorElement);
    const to = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: links.length - 1,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    links[to]?.focus();
  }

  return (
    <ul ref={ref} onKeyDown={move} className={className}>
      {headings.map(({ id, text }, index) => (
        <li key={id}>
          <a
            href={`#${id}`}
            data-tip={text}
            tabIndex={id === stop ? 0 : -1}
            data-autofocus={id === stop ? "" : undefined}
            aria-current={id === current ? "location" : undefined}
            style={{ paddingLeft: `${0.5 + depths[index]! * 0.875}rem` }}
            className="text-muted hover:bg-hover hover:text-fg aria-[current]:text-fg flex items-center rounded-[0.375rem] py-[0.3125rem] pr-2 text-[0.8125rem] leading-[1.125rem] -outline-offset-2 aria-[current]:font-semibold"
            onClick={(event) => {
              const { ctrlKey, metaKey, shiftKey, altKey } = event;
              if (ctrlKey || metaKey || shiftKey || altKey) return;
              event.preventDefault();
              onJump(id);
            }}
          >
            <span className="line-clamp-3 min-w-0 wrap-anywhere">{text}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}
