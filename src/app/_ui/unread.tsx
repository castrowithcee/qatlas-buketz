"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore } from "react";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { MAX_UNREAD_COUNT } from "@/lib/notifications/rules";

const CHANGED = "qatlas-one:notifications-read";

/** What this tab did to notifications: a page from the router cache does not know it yet. */
export const changedHere = new Map<string, "read" | "unread" | "removed">();
let changes = 0;

export function notificationsChanged(
  ids: string[],
  change: "read" | "unread" | "removed",
) {
  for (const id of ids) changedHere.set(id, change);
  changes++;
  window.dispatchEvent(new Event(CHANGED));
}

/** Calls back after each change of this tab. */
export function onNotificationsChanged(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}

export const notificationsRead = (ids: string[]) =>
  notificationsChanged(ids, "read");

/** Renders again when changedHere does. */
export const useChangedHere = () =>
  useSyncExternalStore(
    (listener) => {
      window.addEventListener(CHANGED, listener);
      return () => window.removeEventListener(CHANGED, listener);
    },
    () => changes,
    () => 0,
  );

/**
 * How many notifications are unread. Asked again on navigation, after reading and on return to the
 * tab. Not a server action: those run one after another and would hold up what a person does. The
 * change stream does not fit, it follows one workspace and does not tell of notifications.
 */
export function useUnreadCount(pathname: string): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let asked = 0;
    async function load() {
      const turn = ++asked;
      const response = await fetch(
        `${API_V1_PREFIX}notifications?limit=1&fields=id`,
      ).catch(() => null);
      const body = response?.ok
        ? await response.json().catch(() => null)
        : null;
      // An older answer must not replace a newer one.
      if (body && turn === asked) setCount(body.unread);
    }
    const onVisible = () => {
      if (document.visibilityState === "visible") void load();
    };
    void load();
    window.addEventListener(CHANGED, load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      asked++;
      window.removeEventListener(CHANGED, load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname]);
  return count;
}

const atMost = MAX_UNREAD_COUNT - 1;

export const unreadNumber = (count: number) =>
  count > atMost ? `${atMost}+` : count;

/** The number at the bell, for the eye. */
export function UnreadBadge({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden="true"
      className="bg-accent text-accent-fg absolute top-0.5 left-1/2 ml-1 rounded-full px-1 text-[0.625rem] leading-4 font-semibold whitespace-nowrap md:static md:ml-auto"
    >
      {unreadNumber(count)}
    </span>
  );
}

/** The same for a screen reader, behind the name of the link. */
export function UnreadText({ count }: { count: number }) {
  return count === 0 ? null : <UnreadWords count={count} />;
}

/** On its own, so that a list with nothing unread needs no texts. */
function UnreadWords({ count }: { count: number }) {
  const t = useTranslations("frame");
  return (
    <span className="sr-only">
      {count > atMost
        ? t("unreadMore", { count: atMost })
        : t("unread", { count })}
    </span>
  );
}
