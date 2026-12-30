import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * The browser keeps the content security policy of the page that it has loaded, also when a link leads on from there. A
 * page that needs one of its own asks for that with this.
 */

/** Kept until the page was loaded, so that it is never loaded again and again. */
const KEY = "qatlas-one-own-document";
const never = () => () => {};
/** The document was loaded with the address of such a page. */
let isOwn = false;

function wasLoadedAgain(): boolean {
  try {
    return sessionStorage.getItem(KEY) === window.location.pathname;
  } catch {
    // Without storage nobody would know, so the page stays as it is.
    return true;
  }
}

/** Loads the page anew when only its content was. False until then: what is entered meanwhile would be lost. */
export function useOwnDocument(): boolean {
  const isHydrating = useSyncExternalStore(
    never,
    () => false,
    () => true,
  );
  const [isReady] = useState(() => isHydrating || isOwn || wasLoadedAgain());
  useEffect(() => {
    if (isReady) isOwn = true;
    try {
      if (isReady) return sessionStorage.removeItem(KEY);
      sessionStorage.setItem(KEY, window.location.pathname);
    } catch {
      return;
    }
    window.location.reload();
  }, [isReady]);
  return isReady;
}
