import { useEffect, useSyncExternalStore } from "react";
import { ACCOUNT_PATH, ADMIN_PATH, isInspectionPath } from "@/lib/auth/routes";
import { within } from "./nav-entries";

/*
 * Which pages were open last in this tab, for the ways back and between working and the instance.
 * Kept in sessionStorage per account, so that they survive a reload. The stored values are not
 * trustworthy.
 */

/** What an instance admin changes between. Everybody else has only the first. */
export type Area = "work" | "instance";

const KEYS = {
  /** The last page outside of all settings. */
  app: "qatlas-one-app-return",
  work: "qatlas-one-last-work",
  instance: "qatlas-one-last-instance",
  /** The area that was open last. */
  area: "qatlas-one-last-area",
} as const;
type Kind = keyof typeof KEYS;

const key = (kind: Kind, accountId: string) => `${KEYS[kind]}:${accountId}`;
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

export const pathnameOf = (path: string) => path.split("?")[0]!;

/** The area of a page. Null for the own account, which belongs to the one somebody came from. */
export function areaOf(pathname: string): Area | null {
  if (within(pathname, ACCOUNT_PATH)) return null;
  return within(pathname, ADMIN_PATH) ? "instance" : "work";
}

/** The area whose frame is around a page. Without a workspace an instance admin has nowhere to work. */
export function shownArea(
  pathname: string,
  { admin, hasWorkspace }: { admin: boolean; hasWorkspace: boolean },
  cameFrom: Area,
): Area {
  if (!admin) return "work";
  if (!hasWorkspace) return "instance";
  return areaOf(pathname) ?? cameFrom;
}

/** What was stored, if it is a page of this area. Opening an inspected object again would be noted. */
export function storedPage(area: Area, stored: string | null): string | null {
  const page = appPath(stored);
  if (!page || isInspectionPath(page)) return null;
  return areaOf(pathnameOf(page)) === area ? page : null;
}

// Nothing to follow: it is only written after a page was shown, and read on the next render.
const subscribe = () => () => {};

function useStored(kind: Kind, accountId: string): string | null {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return sessionStorage.getItem(key(kind, accountId));
      } catch {
        // Storage is blocked: the start of an area stands in.
        return null;
      }
    },
    () => null,
  );
}

/** The last page of each kind, null without one that can be opened. */
export function useLastPages(accountId: string) {
  const area: Area =
    useStored("area", accountId) === "instance" ? "instance" : "work";
  return {
    area,
    app: storedPage("work", useStored("app", accountId)),
    work: storedPage("work", useStored("work", accountId)),
    instance: storedPage("instance", useStored("instance", accountId)),
  };
}

export function useRememberPage({
  accountId,
  address,
  area,
  isSettings,
}: {
  accountId: string;
  /** Path and query of the shown page. */
  address: string;
  /** Null for a page that is not to be remembered. */
  area: Area | null;
  isSettings: boolean;
}) {
  useEffect(() => {
    if (!area) return;
    const store = (kind: Kind, value: string) =>
      sessionStorage.setItem(key(kind, accountId), value);
    try {
      store("area", area);
      if (isInspectionPath(address)) return;
      store(area, address);
      if (area === "work" && !isSettings) store("app", address);
    } catch {
      // As above.
    }
  }, [accountId, address, area, isSettings]);
}
