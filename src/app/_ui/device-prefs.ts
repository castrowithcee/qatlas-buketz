/*
 * What the frame remembers on this device. Kept in cookies like the colour scheme (theme.ts), so
 * that the server renders it right away. Their values are not trustworthy.
 */

export const WORKSPACE_COOKIE = "qatlas-one-workspace";
export const SIDEBAR_WIDTH_COOKIE = "qatlas-one-sidebar-width";
export const SIDEBAR_COLLAPSED_COOKIE = "qatlas-one-sidebar-collapsed";

/** The area whose content the sidebar lists. */
export const AREA_COOKIE = "qatlas-one-area";

/** How many areas had room in the head of the frame, which only the browser can measure. */
export const AREAS_SHOWN_COOKIE = "qatlas-one-areas-shown";

/** Whether the page tree beside a page is folded. */
export const PAGE_TREE_CLOSED_COOKIE = "qatlas-one-page-tree-closed";

/** Whether the outline of a page is a column beside it. */
export const OUTLINE_PINNED_COOKIE = "qatlas-one-outline-pinned";

/** How much time a Gantt chart shows at once, see scaleOf. */
export const GANTT_SCALE_COOKIE = "qatlas-one-gantt-scale";

/** Whether the calendar of the tasks leaves out the calendars of others. */
export const OTHER_CALENDARS_HIDDEN_COOKIE =
  "qatlas-one-other-calendars-hidden";

/** Widths of the sidebar in pixels at the default text size; larger text widens it. */
export const SIDEBAR_WIDTH = { min: 208, initial: 264, max: 480 } as const;

export const clampWidth = (width: number) =>
  Math.round(Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, width)));

export type DevicePrefs = {
  /** Only counts if the account has this workspace. */
  workspaceId: string | null;
  width: number;
  collapsed: boolean;
  /** Only counts if there is an area of that name. */
  area: string | null;
  /** Null when all of them had room. */
  areasShown: number | null;
};

/** The workspace last chosen on this device if the account still has it, else its first. */
export const lastWorkspace = <Workspace extends { id: string }>(
  workspaces: Workspace[],
  stored: string | null,
) => workspaces.find(({ id }) => id === stored) ?? workspaces[0];

export function devicePrefs(
  read: (cookie: string) => string | undefined,
): DevicePrefs {
  const width = read(SIDEBAR_WIDTH_COOKIE);
  const areasShown = read(AREAS_SHOWN_COOKIE);
  return {
    workspaceId: read(WORKSPACE_COOKIE) ?? null,
    width:
      width && /^\d{1,4}$/.test(width)
        ? clampWidth(Number(width))
        : SIDEBAR_WIDTH.initial,
    collapsed: read(SIDEBAR_COLLAPSED_COOKIE) === "1",
    area: read(AREA_COOKIE) ?? null,
    areasShown:
      areasShown && /^\d{1,2}$/.test(areasShown) ? Number(areasShown) : null,
  };
}

export function remember(cookie: string, value: string) {
  document.cookie = `${cookie}=${encodeURIComponent(value)}; Path=/; Max-Age=31536000; SameSite=Lax`;
}
