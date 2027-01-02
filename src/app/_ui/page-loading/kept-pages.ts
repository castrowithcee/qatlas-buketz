import { useEffect } from "react";
import { pathnameOf } from "../app-return";
import { CONTENT_ID } from "../content-id";
import {
  isStreamConnected,
  joinStream,
  placeOf as placeOfChange,
} from "../follow-changes";
import { SIGNED_OUT } from "../open-pages";
import { placeOf } from "./place-frame";
import { shapeOf } from "./shapes";

/*
 * Copies of the pages this tab has left, to show at once when one comes back to them. They are only looked at:
 * the page itself always comes from the server. Nothing of them leaves the memory of the tab.
 */

export const MAX_PAGES = 20;
const MAX_AGE_MS = 30 * 60_000;
/** Of one page. A larger one takes too long to copy and is not kept. */
export const MAX_ELEMENTS = 6_000;
const MAX_ELEMENTS_IN_ALL = 30_000;
/** Names the account that a tab of this browser shows. */
const SHOWN_ACCOUNT = "qatlas-one-shown-account";

export type KeptPage = {
  address: string;
  /** What was asked for when the page came, such as a base that leads on to its first table. */
  askedFor: string | null;
  content: HTMLElement;
  size: number;
  at: number;
};

/** The one left last at the end. */
let pages: readonly KeptPage[] = [];
/** The workspace whose losses are heard. Without that nothing is shown. */
let followed: string | null = null;
/** The shown page may still hold what was lost. */
let isShownStale = false;
const listeners = new Set<() => void>();

function setPages(next: readonly KeptPage[]) {
  pages = next;
  for (const tell of listeners) tell();
}

export const keptPages = () => pages;
export function onKeptPages(tell: () => void) {
  listeners.add(tell);
  return () => void listeners.delete(tell);
}

export function pageAddress(pathname: string, params: URLSearchParams) {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function copyOf(main: Element): HTMLElement {
  const copy = main.cloneNode(true) as HTMLElement;
  for (const one of copy.querySelectorAll("dialog, [popover]")) one.remove();
  // Frames and media would load again.
  for (const one of copy.querySelectorAll("iframe, video, audio")) {
    one.replaceChildren();
    one.removeAttribute("src");
    one.removeAttribute("srcdoc");
  }
  // The page that is left stays in the document: its parts are still found by id, and its radio buttons stay chosen.
  for (const one of copy.querySelectorAll("[id], [name]")) {
    if (one.closest("svg")) continue;
    one.removeAttribute("id");
    one.removeAttribute("name");
  }
  return copy;
}

/** Keeps the page that is just being left. */
export function keepPage(address: string, askedFor: string | null) {
  const isStale = isShownStale;
  isShownStale = false;
  const now = Date.now();
  const rest = pages.filter(
    (page) => page.address !== address && now - page.at < MAX_AGE_MS,
  );
  const main = document.querySelector(`#${CONTENT_ID} main`);
  const size = main?.getElementsByTagName("*").length ?? 0;
  if (
    !main ||
    isStale ||
    size > MAX_ELEMENTS ||
    // Elsewhere stands what several workspaces hold.
    !address.startsWith("/workspaces/") ||
    !shapeOf(pathnameOf(address))?.isKept
  ) {
    return setPages(rest);
  }
  let all = rest.reduce((sum, page) => sum + page.size, size);
  while (rest.length >= MAX_PAGES || all > MAX_ELEMENTS_IN_ALL) {
    all -= rest.shift()!.size;
  }
  setPages([
    ...rest,
    { address, askedFor, content: copyOf(main), size, at: now },
  ]);
}

export const isListening = () =>
  followed !== null && isStreamConnected(followed);

export function findPage(address: string): KeptPage | undefined {
  if (!isListening()) return undefined;
  const page =
    pages.find((page) => page.address === address) ??
    pages.findLast(
      (page) =>
        page.askedFor === address &&
        pathnameOf(page.address) !== pathnameOf(address),
    );
  return page && Date.now() - page.at < MAX_AGE_MS ? page : undefined;
}

/** After a loss: any page may hold some of it, the shown one as well. */
export function forgetPages() {
  isShownStale = true;
  setPages([]);
}

/** Forgets what the account may no longer see, and everything once somebody else may look at this browser. */
export function useForgetPages(accountId: string, workspaceId?: string) {
  useEffect(() => {
    if (!workspaceId) return;
    followed = workspaceId;
    const leave = joinStream(workspaceId, {
      changed(change) {
        if (change.kind === "access_lost") forgetPages();
        else if (change.kind === "delete") {
          // It may have moved to where the account does not see it. Pages outside of places list those of all.
          setPages(
            pages.filter(({ address }) => {
              const place = placeOf(pathnameOf(address))?.id;
              return place && place !== placeOfChange(change);
            }),
          );
        }
      },
      missed: () => setPages([]),
      connection(connection) {
        if (connection !== "signed_out" && connection !== "lost") return;
        followed = null;
        forgetPages();
      },
    });
    return () => {
      leave();
      followed = null;
      setPages([]);
    };
  }, [accountId, workspaceId]);

  useEffect(() => {
    const signedOut = new BroadcastChannel(SIGNED_OUT);
    signedOut.onmessage = ({ data }) => data === accountId && forgetPages();
    const shown = new BroadcastChannel(SHOWN_ACCOUNT);
    shown.onmessage = ({ data }) => data !== accountId && forgetPages();
    shown.postMessage(accountId);
    // The browser may keep the document and bring it back after the session.
    window.addEventListener("pagehide", forgetPages);
    return () => {
      signedOut.close();
      shown.close();
      window.removeEventListener("pagehide", forgetPages);
    };
  }, [accountId]);
}
