import { useRouter } from "next/navigation";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { isInspectionPath } from "@/lib/auth/routes";
import { appPath, pathnameOf } from "./app-return";
import {
  currentEntry,
  navAreas,
  within,
  type NavArea,
  type NavWorkspace,
} from "./nav-entries";

/*
 * Which page of each area was open last in this tab, kept like those in app-return.ts, but per
 * workspace as well. The stored values are not trustworthy.
 */

type Workspace = Pick<NavWorkspace, "id" | "personalPlaces">;

const keyOf = (accountId: string, workspaceId: string) =>
  `qatlas-one-last-places:${accountId}:${workspaceId}`;

/** The area a page belongs to. None for what lies in a personal area. */
export const areaOfPage = (
  pathname: string,
  workspace: Workspace | undefined,
): NavArea | undefined =>
  navAreas(workspace?.id ?? null).find((area) =>
    currentEntry(
      area,
      workspace?.id ?? null,
      pathname,
      workspace?.personalPlaces,
    ),
  );

/** What was stored, if it is a page of this area in this workspace. */
export function storedAreaPage(
  area: string,
  workspace: Workspace,
  stored: unknown,
): string | null {
  const page = typeof stored === "string" ? appPath(stored) : null;
  if (!page || isInspectionPath(page)) return null;
  const pathname = pathnameOf(page);
  if (!within(pathname, `/workspaces/${workspace.id}`)) return null;
  return areaOfPage(pathname, workspace)?.area === area ? page : null;
}

function parse(text: string | null): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text ?? "");
    return typeof value === "object" && value !== null
      ? { ...(value as Record<string, unknown>) }
      : {};
  } catch {
    return {};
  }
}

function read(key: string | null): string | null {
  try {
    return key && sessionStorage.getItem(key);
  } catch {
    // Storage is blocked: the overview of an area stands in.
    return null;
  }
}

// Nothing to follow: it is only written after a page was shown, and read on the next render.
const subscribe = () => () => {};

/** Remembers the shown page for its area, and tells the last one of the others. */
export function useAreaPages({
  accountId,
  workspace,
  address,
}: {
  accountId: string;
  workspace: Workspace | undefined;
  /** Path and query of the shown page. */
  address: string;
}): (area: string) => string | null {
  const key = workspace ? keyOf(accountId, workspace.id) : null;
  const stored = useSyncExternalStore(
    subscribe,
    () => read(key),
    () => null,
  );
  const shown = workspace && areaOfPage(pathnameOf(address), workspace)?.area;
  useEffect(() => {
    if (!key || !shown || isInspectionPath(address)) return;
    try {
      const pages = { ...parse(read(key)), [shown]: address };
      sessionStorage.setItem(key, JSON.stringify(pages));
    } catch {
      // As above.
    }
  }, [key, shown, address]);
  return useMemo(() => {
    const pages = parse(stored);
    return (area: string) =>
      workspace ? storedAreaPage(area, workspace, pages[area]) : null;
  }, [stored, workspace]);
}

/** How long a click may take to its page. After that, what is gone was lost while it was open. */
const WAY_MS = 10_000;

let sought: { page: string; overview: string; until: number } | null = null;

/** The click on an area that leads to its last page, which may be gone by now. */
export function seekAreaPage(page: string, overview: string) {
  sought = { page, overview, until: Date.now() + WAY_MS };
}

/**
 * For whatever stands in place of a page that is gone or not allowed: if somebody only chose the
 * area, they get its overview instead. True while that one loads.
 */
export function useOverviewInstead(
  /** There is something entered to show, which must not be passed over. */
  isNeeded = false,
): boolean {
  const router = useRouter();
  const [isLeaving, setLeaving] = useState(false);
  // Before the browser paints, and not before the address is that of the page.
  useLayoutEffect(() => {
    const to = sought;
    sought = null;
    const { pathname, search } = window.location;
    if (isNeeded || !to || to.until < Date.now()) return;
    if (to.page !== pathname + search || to.page === to.overview) return;
    // Only the address tells, and that is set as late as this.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLeaving(true);
    router.replace(to.overview);
    // Only once: what comes later was lost while it was open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return isLeaving;
}
