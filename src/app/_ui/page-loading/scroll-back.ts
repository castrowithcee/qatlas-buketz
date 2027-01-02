import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";
import { CONTENT_ID } from "../content-id";

const TRY_MS = 1_000;
const TAKES_OVER = ["wheel", "touchstart", "pointerdown", "keydown"];

/**
 * Puts a page that was gone back to where it was left. The browser did that before the page was there. Parts of it may
 * still load, so this goes on for a moment, unless somebody moves the page. Returns what ends it.
 */
function scrollBackTo(top: number): () => void {
  const scroll = () => {
    window.scrollTo({ top, behavior: "instant" });
    if (Math.abs(window.scrollY - top) <= 1) end();
  };
  const observer = new ResizeObserver(scroll);
  const timer = setTimeout(end, TRY_MS);
  function end() {
    observer.disconnect();
    clearTimeout(timer);
    for (const type of TAKES_OVER) window.removeEventListener(type, end);
  }
  observer.observe(document.getElementById(CONTENT_ID)!);
  for (const type of TAKES_OVER) window.addEventListener(type, end);
  scroll();
  return end;
}

/**
 * Going back or forward leads to where a page was left. The browser does that by itself only for a page that is there
 * at once.
 */
export function useScrollBack(turns: RefObject<number>, settled: number) {
  /** How far down each page was left. */
  const tops = useRef(new Map<string, number>());
  /** Of the shown page. Going back, the browser moves the page that is left before anybody is told. */
  const top = useRef(0);
  const aim = useRef<number | undefined>(undefined);

  const note = useEffectEvent(() => {
    if (turns.current === settled) top.current = window.scrollY;
  });
  useEffect(() => {
    const onScroll = () => note();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  useLayoutEffect(() => {
    if (turns.current === settled && aim.current !== undefined) {
      return scrollBackTo(aim.current);
    }
  }, [turns, settled]);
  useEffect(() => note(), [settled]);

  return {
    leave: (address: string) => void tops.current.set(address, top.current),
    /** Null for a page that begins at its top, or that the browser moves itself. */
    goTo(address: string | null) {
      aim.current = address === null ? undefined : tops.current.get(address);
    },
    aim: () => aim.current,
  };
}
