/** An event of the window, because the part of the app that starts first shares no module with the pages. */
const STARTS = "qatlas-one:navigation";

type Start = {
  href: string;
  /** Goes back or forward. */
  isInHistory: boolean;
};

/**
 * Tells that the router leaves for another address, its own back and forward included, but not for a refresh.
 * Next.js calls it within the transition that ends once the new page is there.
 */
export function navigationStarts(href: string, type?: string) {
  const detail: Start = { href, isInHistory: type === "traverse" };
  window.dispatchEvent(new CustomEvent(STARTS, { detail }));
}

/** Calls back within that transition. Returns what ends it. */
export function onNavigation(start: (navigation: Start) => void) {
  const listener = (event: Event) =>
    start((event as CustomEvent<Start>).detail);
  window.addEventListener(STARTS, listener);
  return () => window.removeEventListener(STARTS, listener);
}
