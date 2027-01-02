"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Heading } from "@/lib/pages/format/html";
import { coveredTop } from "./covered-top";

/** With fewer there is nothing to choose from. */
const MIN_HEADINGS = 3;

/** What is shown of a closed section is its title only, in the HTML of a page and in the editor. */
const CLOSED =
  'details:not([open]), [data-block="details"]:not(details, [data-open])';

export type Outline = {
  /** Empty when there are too few to choose from. */
  headings: Heading[];
  /** The section that is being read, null as long as nobody knows. */
  current: string | null;
  jump: (id: string) => void;
};

/** What is written right now takes the place of what the server sent. */
export type LiveOutline = {
  headings: Heading[];
  /** Puts the cursor there. False: the heading itself has to take the focus. */
  focus: (id: string) => boolean;
};
type SetLive = (
  next: LiveOutline | null | ((now: LiveOutline | null) => LiveOutline | null),
) => void;

const OutlineContext = createContext<Outline>({
  headings: [],
  current: null,
  jump: () => {},
});
const LiveContext = createContext<SetLive>(() => {});

export const useOutline = () => useContext(OutlineContext);
/** For the editor, to tell the headings as they are now. */
export const useSetLiveOutline = () => useContext(LiveContext);

/** The last heading that has reached the top of the window, or the last of all at the end of the page. */
function currentOf(headings: Heading[]): string {
  const shown = headings.flatMap(({ id }) => {
    const element = document.getElementById(id);
    return element && !element.closest(CLOSED) ? [{ id, element }] : [];
  });
  if (shown.length === 0) return headings[0]!.id;
  const { scrollTop, clientHeight, scrollHeight } = document.documentElement;
  if (scrollTop > 4 && scrollTop + clientHeight >= scrollHeight - 2) {
    return shown.at(-1)!.id;
  }
  // Where a jump stops, and some room for a scroll that ends a little short.
  const margin = getComputedStyle(shown[0]!.element).scrollMarginTop;
  const edge = coveredTop() + (parseFloat(margin) || 0) + 24;
  const passed = shown.findLast(
    ({ element }) => element.getBoundingClientRect().top <= edge,
  );
  return (passed ?? shown[0]!).id;
}

/** Follows the scrolling. After a jump its target stays, also when it cannot reach the top of the window. */
function useCurrent(headings: Heading[]) {
  const [current, setCurrent] = useState<string | null>(null);
  const target = useRef<string | null>(null);
  useEffect(() => {
    if (headings.length === 0) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const held = headings.some(({ id }) => id === target.current);
      setCurrent(held ? target.current : currentOf(headings));
    };
    const soon = () => void (frame ||= requestAnimationFrame(read));
    const release = () => void (target.current = null);
    const byHand = ["wheel", "touchmove", "keydown", "pointerdown"];
    const listen = { capture: true, passive: true };
    soon();
    document.addEventListener("scroll", soon, listen);
    window.addEventListener("resize", soon);
    for (const it of byHand) document.addEventListener(it, release, listen);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", soon, listen);
      window.removeEventListener("resize", soon);
      for (const it of byHand) {
        document.removeEventListener(it, release, listen);
      }
    };
  }, [headings]);
  const hold = useCallback((id: string) => {
    target.current = id;
    setCurrent(id);
  }, []);
  return { current, hold };
}

/** Opens the sections around an element. Tells whether one was closed. */
function openAround(element: HTMLElement): boolean {
  let wasClosed = false;
  for (
    let section = element.closest("details");
    section;
    section = section.parentElement!.closest("details")
  ) {
    wasClosed ||= !section.open;
    section.open = true;
  }
  return wasClosed;
}

/**
 * Knows the headings of the page in it and the way to them, for all that shows them. It needs nothing but the text,
 * whose headings carry their IDs.
 */
export function OutlineProvider({
  headings: sent,
  children,
}: {
  /** Of the HTML. */
  headings: Heading[];
  children: ReactNode;
}) {
  const [live, setLive] = useState<LiveOutline | null>(null);
  const all = live?.headings ?? sent;
  const headings = useMemo(() => (all.length < MIN_HEADINGS ? [] : all), [all]);
  const { current, hold } = useCurrent(headings);
  const focus = live?.focus;

  // The router only scrolls to the target of an address, and not every browser opens the section around it.
  useEffect(() => {
    const reveal = () => {
      const { hash } = window.location;
      if (!hash.startsWith("#block-")) return;
      const element = document.getElementById(hash.slice(1));
      if (element && openAround(element)) element.scrollIntoView();
    };
    reveal();
    window.addEventListener("hashchange", reveal);
    return () => window.removeEventListener("hashchange", reveal);
  }, []);

  const jump = useCallback(
    (id: string) => {
      // Unlike a new hash it does not scroll at once.
      if (window.location.hash !== `#${id}`) {
        window.history.pushState(null, "", `#${id}`);
      }
      hold(id);
      const hasFocus = focus?.(id) ?? false;
      const element = document.getElementById(id);
      if (!element) return;
      openAround(element);
      if (!hasFocus) {
        // From here the keyboard goes on, without another stop on its way.
        element.tabIndex = -1;
        element.focus({ preventScroll: true });
      }
      const still = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      element.scrollIntoView({
        block: "start",
        behavior: still ? "auto" : "smooth",
      });
    },
    [focus, hold],
  );
  const outline = useMemo(
    () => ({ headings, current, jump }),
    [headings, current, jump],
  );
  return (
    <LiveContext value={setLive}>
      <OutlineContext value={outline}>{children}</OutlineContext>
    </LiveContext>
  );
}
