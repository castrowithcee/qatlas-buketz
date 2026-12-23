import { useEffect, useSyncExternalStore } from "react";

/*
 * Where "Zurück zur App" leads: the last page of the app in this tab. Kept in sessionStorage per
 * account, so that it survives a reload. The stored value is not trustworthy.
 */

const key = (accountId: string) => `buketz-app-return:${accountId}`;
const BASE = "http://app.invalid";

/** A path of this app, without host; null for anything else. */
export function appPath(value: string | null): string | null {
  // Browsers drop tabs and line breaks and read "\" as "/", which would name another host.
  if (!value || !value.startsWith("/") || /[\\\u0000-\u0020]/.test(value)) {
    return null;
  }
  const url = new URL(value, BASE);
  if (url.origin !== BASE || url.pathname.startsWith("//")) return null;
  if (url.pathname === "/api" || url.pathname.startsWith("/api/")) return null;
  return url.pathname + url.search;
}

// Nothing to follow: it is only written on pages of the app, and read on the next render.
const subscribe = () => () => {};

export function useAppReturn({
  accountId,
  address,
  inSettings,
  isSettings,
  fallback,
}: {
  accountId: string;
  /** Path and query of the shown page. */
  address: string;
  inSettings: boolean;
  isSettings: (pathname: string) => boolean;
  fallback: string;
}): string {
  useEffect(() => {
    if (inSettings) return;
    try {
      sessionStorage.setItem(key(accountId), address);
    } catch {
      // Storage is blocked: the start page stands in.
    }
  }, [accountId, address, inSettings]);
  const stored = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return sessionStorage.getItem(key(accountId));
      } catch {
        return null;
      }
    },
    () => null,
  );
  const target = appPath(stored);
  // Never back into the frame.
  return target && !isSettings(target.split("?")[0]!) ? target : fallback;
}
