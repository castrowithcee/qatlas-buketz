/** An event of the window, because the part of the app that starts first shares no module with the pages. */
const STARTS = "qatlas-one:navigation";

/**
 * Tells that the router leaves for another address, its own back and forward included, but not for a refresh.
 * Next.js calls it within the transition that ends once the new page is there.
 */
export function navigationStarts(href: string) {
  window.dispatchEvent(new CustomEvent(STARTS, { detail: href }));
}

/** Calls back within that transition. Returns what ends it. */
export function onNavigation(start: (href: string) => void) {
  const listener = (event: Event) =>
    start((event as CustomEvent<string>).detail);
  window.addEventListener(STARTS, listener);
  return () => window.removeEventListener(STARTS, listener);
}
