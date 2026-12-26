import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { IsRefreshing } from "@/app/_ui/live-place";
import {
  COMMENT_PARAM,
  ENTRY_PARAM,
  NOTIFICATION_PARAM,
} from "@/lib/auth/routes";

/**
 * The entry that is open is a parameter of the address of its view, which stays where it is. It is changed
 * without the router, because the server has nothing to render for it.
 */
export type EntryAddress = {
  /** Null while none is open. */
  id: string | null;
  /** It was opened by its address and stands in place of its view, instead of over it. */
  isPage: boolean;
  /** The address without it. */
  view: string;
  open: (id: string) => void;
  close: () => void;
  /** From in place of the view to over it. */
  openOver: () => void;
};

function addressWith(path: string, search: string, id: string | null): string {
  const params = new URLSearchParams(search);
  // They belong to the entry that was opened by the address.
  params.delete(COMMENT_PARAM);
  params.delete(NOTIFICATION_PARAM);
  if (id === null) params.delete(ENTRY_PARAM);
  else params.set(ENTRY_PARAM, id);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}
const entryNow = () =>
  new URLSearchParams(window.location.search).get(ENTRY_PARAM);
const addressNow = (id: string | null) =>
  addressWith(window.location.pathname, window.location.search, id);

export function useEntryAddress(): EntryAddress {
  const path = usePathname();
  const params = useSearchParams();
  const asked = params.get(ENTRY_PARAM);
  // The router can miss a change of the history that comes while it loads something, then it still tells of the
  // entry before. What counts is the address of the window, which it only has once it is done with a page.
  const [id, setId] = useState(asked);
  const view = addressWith(path, params.toString(), null);
  const [isPage, setPage] = useState(id !== null);
  if (isPage && id === null) setPage(false);

  /** The view that going back leads to. Another one, such as after a new filter, would be lost by that. */
  const behind = useRef<string>(null);
  /** Going back takes a moment, and a second time would leave the view. */
  const isLeaving = useRef(false);
  /** Chosen meanwhile. Opened at once, it would go with the entry that is being closed. */
  const chosen = useRef<string>(null);

  const router = useRouter();
  const isRefreshing = use(IsRefreshing);
  /**
   * After every change of the history. Next.js does not learn the new query from that. It takes the answer to a
   * refresh for that of another page then, and the second time in a row it loads the whole page anew, which a
   * change during the refresh leads to.
   */
  function tellRouter() {
    if (!isRefreshing.current) return;
    const { pathname, search } = window.location;
    router.replace(pathname + search, { scroll: false });
  }
  useEffect(() => {
    if (id === null) behind.current = view;
  }, [id, view]);

  function show(next: string) {
    // Another entry takes the place of the open one, so that closing still leads back to the view.
    const how = entryNow() === null ? "pushState" : "replaceState";
    window.history[how](null, "", addressNow(next));
    tellRouter();
    setId(next);
  }
  const follow = useEffectEvent(() => {
    const now = entryNow();
    if (now === null) isLeaving.current = false;
    const next = chosen.current;
    if (isLeaving.current || next === null) return setId(now);
    chosen.current = null;
    show(next);
  });
  useEffect(() => {
    const onBack = () => {
      isLeaving.current = false;
      follow();
    };
    follow();
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  }, [asked]);

  return {
    id,
    isPage,
    view,
    open(next) {
      if (isLeaving.current) chosen.current = next;
      else if (next !== entryNow()) show(next);
    },
    close() {
      chosen.current = null;
      if (isLeaving.current) return;
      if (isPage || behind.current !== view) {
        window.history.replaceState(null, "", addressNow(null));
        tellRouter();
        setId(null);
      } else {
        isLeaving.current = true;
        window.history.back();
      }
    },
    openOver() {
      const item = addressNow(id);
      window.history.replaceState(null, "", addressNow(null));
      window.history.pushState(null, "", item);
      tellRouter();
      behind.current = view;
      setPage(false);
    },
  };
}
