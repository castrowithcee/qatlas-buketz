import { useEffect } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { createLoop } from "./chat/loop";
import { onNotificationsChanged } from "./unread";

/** Changes close together make one request, and what was read in the chat has reached the server by then. */
export const BADGE_MS = 2_000;

/** Not every browser has a number on the symbol of the app. */
const isSupported = () => "setAppBadge" in navigator;

export function clearAppBadge() {
  if (isSupported()) void navigator.clearAppBadge().catch(() => {});
}

const loop = createLoop(async () => {
  const response = await fetch(`${API_V1_PREFIX}notifications/badge`).catch(
    () => null,
  );
  if (response?.status === 401) return clearAppBadge();
  const body = response?.ok ? await response.json().catch(() => null) : null;
  // The next change or return to the tab asks again.
  if (!body) return;
  if (body.count === 0) return clearAppBadge();
  await navigator.setAppBadge(body.count).catch(() => {});
});

const ask = () => {
  if (isSupported()) loop.request(BADGE_MS);
};

/**
 * Keeps the number on the symbol of the app while a tab is open: when one of the shown numbers changes, after
 * reading here and on return to the tab. With the app closed the service worker sets it.
 */
export function useAppBadge(unread: number, chat: number) {
  useEffect(ask, [unread, chat]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") ask();
    };
    const end = onNotificationsChanged(ask);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      end();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
}
