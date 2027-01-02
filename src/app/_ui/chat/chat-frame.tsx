"use client";

import {
  createContext,
  use,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { chatPath } from "@/lib/auth/routes";
import { LoadingSpot } from "../page-loading/spot";
import { ChannelNav } from "./channel-nav";
import { CHAT_GRID } from "./chat-grid";
import { createStore } from "./store";

/** The channel that the page shows, for the list beside it. */
const Opened = createContext(createStore<string | null>(null));

/** Whether the account manages the agents of the workspace. */
export const ManagesAgents = createContext(false);

export const MaxFileBytes = createContext(0);
/** The size of the largest file that the server takes. */
export const useMaxFileBytes = () => use(MaxFileBytes);

export function useShowOpened(channelId: string) {
  const opened = use(Opened);
  useEffect(() => {
    opened.set(channelId);
    return () => opened.set(null);
  }, [opened, channelId]);
}

/** Below that it is the browser that changes its bars, not a keyboard. */
const KEYBOARD_HEIGHT = 150;

/**
 * Fills the part of the window above an on-screen keyboard while somebody writes on a phone. Safari
 * leaves the page as high as it was and moves it, so that the field would be somewhere behind.
 */
export function useKeyboardRoom() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const seen = window.visualViewport;
    const element = ref.current!;
    if (!seen) return;
    const place = () => {
      const isTyping =
        element.contains(document.activeElement) &&
        document.activeElement!.matches("textarea, input") &&
        // Zoomed in the same is true.
        seen.scale < 1.05 &&
        window.innerHeight - seen.height > KEYBOARD_HEIGHT;
      element.toggleAttribute("data-typing", isTyping);
      element.style.setProperty("--seen-top", `${seen.offsetTop}px`);
      element.style.setProperty("--seen-height", `${seen.height}px`);
    };
    seen.addEventListener("resize", place);
    seen.addEventListener("scroll", place);
    return () => {
      seen.removeEventListener("resize", place);
      seen.removeEventListener("scroll", place);
    };
  }, []);
  return ref;
}

/** The pages of the chat: the head, and below it the channels and one of them side by side. */
export function ChatFrame({
  workspaceId,
  accountId,
  maxFileBytes,
  managesAgents = false,
  children,
}: {
  workspaceId: string;
  accountId: string;
  maxFileBytes: number;
  managesAgents?: boolean;
  children: ReactNode;
}) {
  const main = useKeyboardRoom();
  const [opened] = useState(() => createStore<string | null>(null));
  return (
    <Opened value={opened}>
      <main
        ref={main}
        className={`bg-bg md:rounded-content h-[calc(100dvh-var(--phone-room)-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-60 w-full min-w-0 data-typing:fixed data-typing:inset-x-0 data-typing:top-(--seen-top) data-typing:z-20 data-typing:h-(--seen-height)! data-typing:min-h-0 data-typing:pt-[env(safe-area-inset-top)] md:h-[calc(100dvh-var(--top-bar)-0.5rem-2px)] ${CHAT_GRID}`}
      >
        <ChannelNav
          workspaceId={workspaceId}
          accountId={accountId}
          opened={opened}
        />
        <LoadingSpot
          level="part"
          path={chatPath(workspaceId)}
          isBelow
          className="col-span-full row-start-1 row-end-3"
        />
        <MaxFileBytes value={maxFileBytes}>
          <ManagesAgents value={managesAgents}>{children}</ManagesAgents>
        </MaxFileBytes>
      </main>
    </Opened>
  );
}
