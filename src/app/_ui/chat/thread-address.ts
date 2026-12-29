import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_MESSAGE_PARAM, CHAT_THREAD_PARAM } from "@/lib/auth/routes";
import { UUID } from "./conversation-view";

/** Marks an entry of the history that lies over the one of its channel. */
const IS_OVER = "chatThreadIsOver";
const isOver = () => window.history.state?.[IS_OVER] === true;
const threadNow = () =>
  new URLSearchParams(window.location.search).get(CHAT_THREAD_PARAM);

/**
 * The thread that is open is a parameter of the address that shows its channel. It is changed without the
 * router, because the server has nothing to render for it and the channel stays as it is.
 */
export function useThreadAddress(channelPath: string) {
  const asked = useSearchParams().toString();
  // The router can miss a change of the history that comes while it loads something.
  const [search, setSearch] = useState(asked);
  const [isChosen, setChosen] = useState(false);
  /** Going back takes a moment, and a second time would leave the channel. */
  const isLeaving = useRef(false);
  useEffect(() => {
    const follow = () => {
      isLeaving.current = false;
      setSearch(window.location.search);
    };
    follow();
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, [asked]);

  const params = new URLSearchParams(search);
  const named = params.get(CHAT_THREAD_PARAM);
  const threadId = named !== null && UUID.test(named) ? named : null;
  const open = useCallback(
    (id: string) => {
      const before = threadNow();
      if (isLeaving.current || id === before) return;
      // Another one takes the place of the open one, so that going back closes it as well.
      const how = before === null ? "pushState" : "replaceState";
      window.history[how](
        { [IS_OVER]: before === null || isOver() },
        "",
        `${channelPath}?${CHAT_THREAD_PARAM}=${id}`,
      );
      setChosen(true);
      setSearch(window.location.search);
    },
    [channelPath],
  );
  return {
    /** The message that it hangs on. Null while none is open. */
    threadId,
    /** The reply to begin with. */
    replyId: threadId && params.get(CHAT_MESSAGE_PARAM),
    /** Opened here instead of by the address. */
    isChosen,
    open,
    close() {
      if (isLeaving.current) return;
      if (isOver()) {
        isLeaving.current = true;
        return window.history.back();
      }
      window.history.replaceState(null, "", channelPath);
      setSearch("");
    },
  };
}
